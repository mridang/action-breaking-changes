/**
 * @file Downloads the TypeDoc artifacts of a pull request's base and head
 * commits, unpacking the raw tar files that are uploaded without an archive.
 */
import { mkdir, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { getOctokit } from '@actions/github';
import artifact from '@actions/artifact';
import { extractTar } from '@actions/tool-cache';

/** Byte offset of the `ustar` marker in a POSIX or GNU tar header. */
const TAR_MAGIC_OFFSET = 257;

/** The marker that every tar header carries at {@link TAR_MAGIC_OFFSET}. */
const TAR_MAGIC = 'ustar';

/** The number of runs to search for the base commit's docs. */
const RUNS_TO_SEARCH = 10;

/** The location of a workflow run that is outside the current run. */
interface RunLocation {
  /** The token that can read the workflow run's artifacts. */
  token: string;
  /** The id of the workflow run. */
  workflowRunId: number;
  /** The owner of the repository that holds the run. */
  repositoryOwner: string;
  /** The name of the repository that holds the run. */
  repositoryName: string;
}

/** The docs folders downloaded for a pull request. */
export interface DownloadedDocumentation {
  /** The folder with the docs of the pull request's base commit, if any. */
  base: string | null;
  /** The folder with the docs of the pull request's head commit. */
  head: string;
}

/** The inputs that locate the docs artifacts of a pull request. */
export interface DocumentationRequest {
  /** The token used to read workflow runs and their artifacts. */
  token: string;
  /** The owner of the repository. */
  owner: string;
  /** The name of the repository. */
  repo: string;
  /** The file name of the workflow that uploads the docs. */
  workflow: string;
  /** The commit at the tip of the pull request's head branch. */
  headSha: string;
  /** The commit the pull request is based on. */
  baseSha: string;
  /** The folder that receives every download. */
  workDir: string;
}

/**
 * Lists the names an artifact of a commit can carry. The zip form is the
 * default upload, and the tar form is the raw file uploaded without an archive.
 * @param sha - The commit the docs were generated for.
 * @returns The artifact names to look for, in order of preference.
 * @example
 * ```ts
 * // Returns ['docs-abc123', 'docs-abc123.tar'].
 * const names = documentationArtifactNames('abc123');
 * ```
 */
export function documentationArtifactNames(sha: string): string[] {
  return [`docs-${sha}`, `docs-${sha}.tar`];
}

/**
 * Picks the first artifact whose name is one of the given names.
 * @param artifacts - The artifacts to search.
 * @param names - The names to look for, in order of preference.
 * @returns The artifact that matches the first name, or `undefined`.
 * @example
 * ```ts
 * const found = firstNamedArtifact(artifacts, ['docs-abc', 'docs-abc.tar']);
 * ```
 */
function firstNamedArtifact<T extends { name: string }>(
  artifacts: T[],
  names: string[],
): T | undefined {
  return names
    .map((name) => artifacts.find((candidate) => candidate.name === name))
    .find((candidate) => candidate !== undefined);
}

/**
 * Tells whether a file is a tar archive by reading its header.
 * @param file - The path of the file to check.
 * @returns True when the file carries the tar `ustar` marker.
 * @example
 * ```ts
 * const isTar = await isTarFile('/tmp/docs-abc123.tar');
 * ```
 */
async function isTarFile(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(TAR_MAGIC_OFFSET + TAR_MAGIC.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return (
      bytesRead === header.length &&
      header.toString('latin1', TAR_MAGIC_OFFSET) === TAR_MAGIC
    );
  } finally {
    await handle.close();
  }
}

/**
 * Unpacks a downloaded tar artifact. A downloaded folder without a tar file
 * is already the docs folder, so it is returned unchanged.
 * @param downloaded - The folder the artifact was downloaded into.
 * @param unpackInto - The folder to extract a tar file into.
 * @returns The folder that holds the docs.
 * @example
 * ```ts
 * const docsDir = await unpackArtifact('/tmp/raw', '/tmp/unpacked');
 * ```
 */
async function unpackArtifact(
  downloaded: string,
  unpackInto: string,
): Promise<string> {
  const entries = await readdir(downloaded, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(downloaded, entry.name));
  const tarFlags = await Promise.all(
    files.map(async (file) => isTarFile(file)),
  );
  const tarFile = files.find((_file, index) => tarFlags[index]);
  if (tarFile === undefined) {
    return downloaded;
  }
  await mkdir(unpackInto, { recursive: true });
  await extractTar(tarFile, unpackInto, 'x');
  return unpackInto;
}

/**
 * Downloads one artifact and returns the folder that holds its docs.
 * @param artifactId - The id of the artifact to download.
 * @param destination - The folder that receives the download.
 * @param location - The run to read the artifact from, when it is not the
 * current run.
 * @returns The folder that holds the docs of the artifact.
 * @example
 * ```ts
 * const dir = await fetchArtifact(42, '/tmp/head');
 * ```
 */
async function fetchArtifact(
  artifactId: number,
  destination: string,
  location?: RunLocation,
): Promise<string> {
  const downloaded = path.join(destination, 'raw');
  await mkdir(downloaded, { recursive: true });
  await artifact.downloadArtifact(artifactId, {
    path: downloaded,
    findBy: location,
  });
  return unpackArtifact(downloaded, path.join(destination, 'docs'));
}

/**
 * Finds the docs artifact of the current workflow run for a commit.
 * @param sha - The commit the docs were generated for.
 * @returns The artifact id, or `undefined` when the run has none.
 * @example
 * ```ts
 * const id = await findHeadArtifactId('abc123');
 * ```
 */
async function findHeadArtifactId(sha: string): Promise<number | undefined> {
  const { artifacts } = await artifact.listArtifacts();
  return firstNamedArtifact(artifacts, documentationArtifactNames(sha))?.id;
}

/**
 * Finds the docs of the base commit in the successful push runs of the
 * documentation workflow.
 * @param request - The inputs that locate the docs artifacts.
 * @returns The folder that holds the base docs, or `undefined` when no run
 * for the base commit has them.
 * @example
 * ```ts
 * const base = await downloadBaseDocumentation(request);
 * ```
 */
async function downloadBaseDocumentation(
  request: DocumentationRequest,
): Promise<string | null> {
  const octokit = getOctokit(request.token);
  const { data } = await octokit.rest.actions.listWorkflowRuns({
    owner: request.owner,
    repo: request.repo,
    workflow_id: request.workflow,
    head_sha: request.baseSha,
    event: 'push',
    status: 'success',
    per_page: RUNS_TO_SEARCH,
  });
  const matches = await Promise.all(
    data.workflow_runs.map(async (run) => {
      const location: RunLocation = {
        token: request.token,
        workflowRunId: run.id,
        repositoryOwner: request.owner,
        repositoryName: request.repo,
      };
      const { artifacts } = await artifact.listArtifacts({ findBy: location });
      const found = firstNamedArtifact(
        artifacts,
        documentationArtifactNames(request.baseSha),
      );
      return found && { id: found.id, location };
    }),
  );
  const match = matches.find((candidate) => candidate !== undefined);
  if (match === undefined) {
    return null;
  }
  return fetchArtifact(
    match.id,
    path.join(request.workDir, 'base'),
    match.location,
  );
}

/**
 * Downloads the docs of the pull request's base and head commits. The base
 * docs are optional, and the head docs are required.
 * @param request - The inputs that locate the docs artifacts.
 * @returns The base folder, or `undefined` when no base docs exist, and the
 * head folder.
 * @throws {Error} If the head commit has no docs artifact in the current run.
 * @example
 * ```ts
 * const docs = await downloadDocumentation(request);
 * ```
 */
export async function downloadDocumentation(
  request: DocumentationRequest,
): Promise<DownloadedDocumentation> {
  const base = await downloadBaseDocumentation(request);
  const headId = await findHeadArtifactId(request.headSha);
  if (headId === undefined) {
    throw new Error(
      `No docs artifact named docs-${request.headSha} was found in this run. Upload the docs with the ${request.workflow} workflow first.`,
    );
  }
  const head = await fetchArtifact(headId, path.join(request.workDir, 'head'));
  return { base, head };
}
