/**
 * @file Downloads the docs artifacts of a pull request's base and head commits,
 * unpacking the raw tar files that are uploaded without an archive.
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

/** The number of ancestors of the base commit to search when it has no docs. */
const ANCESTORS_TO_SEARCH = 10;

/** The location of a workflow run that is outside the current run. */
export interface RunLocation {
  /** The token that can read the workflow run's artifacts. */
  token: string;
  /** The id of the workflow run. */
  workflowRunId: number;
  /** The owner of the repository that holds the run. */
  repositoryOwner: string;
  /** The name of the repository that holds the run. */
  repositoryName: string;
}

/** An artifact as the artifact service lists it. */
export interface NamedArtifact {
  /** The id of the artifact. */
  id: number;
  /** The name the artifact was uploaded under. */
  name: string;
}

/** The GitHub calls that the docs download makes. */
export interface DocumentationClient {
  /** Lists the successful push runs of the documentation workflow for a commit. */
  listRunIds(request: DocumentationRequest, sha: string): Promise<number[]>;
  /**
   * Lists the commits before a commit on its branch, nearest first. The commit
   * itself is not listed.
   */
  listAncestorShas(
    request: DocumentationRequest,
    sha: string,
  ): Promise<string[]>;
  /** Lists the artifacts of the current run, or of the run in `location`. */
  listArtifacts(location?: RunLocation): Promise<NamedArtifact[]>;
  /** Downloads one artifact into a folder, from the current run or `location`. */
  downloadArtifact(
    artifactId: number,
    destination: string,
    location?: RunLocation,
  ): Promise<void>;
}

/** The docs folders downloaded for a pull request. */
export interface DownloadedDocumentation {
  /** The folder with the docs of the pull request's base commit, if any. */
  base: string | null;
  /**
   * The commit that the base docs were generated for. It is the base commit,
   * unless that commit had no docs and the nearest ancestor with docs was used.
   */
  baseDocsSha?: string;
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
export function firstNamedArtifact<T extends { name: string }>(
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
export async function isTarFile(file: string): Promise<boolean> {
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
export async function unpackArtifact(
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
 * @param client - The GitHub calls to download the artifact with.
 * @param artifactId - The id of the artifact to download.
 * @param destination - The folder that receives the download.
 * @param location - The run to read the artifact from, when it is not the
 * current run.
 * @returns The folder that holds the docs of the artifact.
 * @example
 * ```ts
 * const dir = await fetchArtifact(client, 42, '/tmp/head');
 * ```
 */
async function fetchArtifact(
  client: DocumentationClient,
  artifactId: number,
  destination: string,
  location?: RunLocation,
): Promise<string> {
  const downloaded = path.join(destination, 'raw');
  await mkdir(downloaded, { recursive: true });
  await client.downloadArtifact(artifactId, downloaded, location);
  return unpackArtifact(downloaded, path.join(destination, 'docs'));
}

/**
 * Finds the docs artifact of one commit in its successful push runs.
 * @param request - The inputs that locate the docs artifacts.
 * @param client - The GitHub calls that list runs and artifacts.
 * @param sha - The commit whose docs are wanted.
 * @returns The artifact and the run that holds it, or `undefined`.
 * @example
 * ```ts
 * const found = await findDocumentation(request, client, request.baseSha);
 * ```
 */
async function findDocumentation(
  request: DocumentationRequest,
  client: DocumentationClient,
  sha: string,
): Promise<{ id: number; location: RunLocation } | undefined> {
  const runIds = await client.listRunIds(request, sha);
  const matches = await Promise.all(
    runIds.map(async (runId) => {
      const location: RunLocation = {
        token: request.token,
        workflowRunId: runId,
        repositoryOwner: request.owner,
        repositoryName: request.repo,
      };
      const artifacts = await client.listArtifacts(location);
      const found = firstNamedArtifact(
        artifacts,
        documentationArtifactNames(sha),
      );
      return found && { id: found.id, location };
    }),
  );
  return matches.find((candidate) => candidate !== undefined);
}

/**
 * Finds the docs of the first commit of a list that has them.
 * @param request - The inputs that locate the docs artifacts.
 * @param client - The GitHub calls that list runs and artifacts.
 * @param shas - The commits to try, in order.
 * @returns The artifact, its run and the commit it belongs to, or `undefined`.
 * @example
 * ```ts
 * const found = await findFirst(request, client, ['abc', 'def']);
 * ```
 */
async function findFirst(
  request: DocumentationRequest,
  client: DocumentationClient,
  shas: string[],
): Promise<{ id: number; location: RunLocation; sha: string } | undefined> {
  const sha = shas.at(0);
  if (sha === undefined) {
    return undefined;
  }
  const found = await findDocumentation(request, client, sha);
  return found === undefined
    ? findFirst(request, client, shas.slice(1))
    : { ...found, sha };
}

/**
 * Finds the docs of the base commit in the successful push runs of the
 * documentation workflow. A base commit without docs, such as a release commit
 * that skips CI, falls back to the nearest ancestor that has them.
 * @param request - The inputs that locate the docs artifacts.
 * @param client - The GitHub calls that list runs and artifacts.
 * @returns The folder that holds the base docs and the commit they belong to,
 * or `null` when neither the base commit nor an ancestor has them.
 * @example
 * ```ts
 * const base = await downloadBaseDocumentation(request, client);
 * ```
 */
async function downloadBaseDocumentation(
  request: DocumentationRequest,
  client: DocumentationClient,
): Promise<{ folder: string; sha: string } | null> {
  const found = await findFirst(request, client, [request.baseSha]);
  const match =
    found ??
    (await findFirst(
      request,
      client,
      await client.listAncestorShas(request, request.baseSha),
    ));
  if (match === undefined) {
    return null;
  }
  const { sha, ...artifactMatch } = match;
  const folder = await fetchArtifact(
    client,
    artifactMatch.id,
    path.join(request.workDir, 'base'),
    artifactMatch.location,
  );
  return { folder, sha };
}

/**
 * Downloads the docs of the pull request's base and head commits. The base
 * docs are optional, and the head docs are required.
 * @param request - The inputs that locate the docs artifacts.
 * @param client - The GitHub calls that list runs and artifacts. Defaults to
 * the GitHub API and the artifact service.
 * @returns The base folder, or `null` when no base docs exist, and the head
 * folder.
 * @throws {Error} If the head commit has no docs artifact in the current run.
 * @example
 * ```ts
 * const docs = await downloadDocumentation(request);
 * ```
 */
export async function downloadDocumentation(
  request: DocumentationRequest,
  client: DocumentationClient = createDocumentationClient(request.token),
): Promise<DownloadedDocumentation> {
  const base = await downloadBaseDocumentation(request, client);
  const artifacts = await client.listArtifacts();
  const headArtifact = firstNamedArtifact(
    artifacts,
    documentationArtifactNames(request.headSha),
  );
  if (headArtifact === undefined) {
    throw new Error(
      `No docs artifact named docs-${request.headSha} was found in this run. Upload the docs with the ${request.workflow} workflow first.`,
    );
  }
  const head = await fetchArtifact(
    client,
    headArtifact.id,
    path.join(request.workDir, 'head'),
  );
  return base === null
    ? { base: null, head }
    : { base: base.folder, baseDocsSha: base.sha, head };
}

/**
 * Picks the runs that a push started and that succeeded. The runs are filtered
 * here because the `status` filter of GitHub's API can omit older runs.
 * @param runs - The workflow runs of one commit.
 * @returns The ids of the successful push runs.
 * @example
 * ```ts
 * const ids = successfulPushRunIds(data.workflow_runs);
 * ```
 */
export function successfulPushRunIds(
  runs: { id: number; event: string; conclusion: string | null }[],
): number[] {
  return runs.flatMap((run) =>
    run.event === 'push' && run.conclusion === 'success' ? [run.id] : [],
  );
}

/**
 * Creates the GitHub calls that the docs download makes, backed by the GitHub
 * API and the artifact service.
 * @param token - The token used to read workflow runs and their artifacts.
 * @returns The client that the download uses.
 * @example
 * ```ts
 * const client = createDocumentationClient(token);
 * ```
 */
function createDocumentationClient(token: string): DocumentationClient {
  const octokit = getOctokit(token);
  return {
    async listRunIds(request, sha) {
      const { data } = await octokit.rest.actions.listWorkflowRuns({
        owner: request.owner,
        repo: request.repo,
        workflow_id: request.workflow,
        head_sha: sha,
        per_page: RUNS_TO_SEARCH,
      });
      return successfulPushRunIds(data.workflow_runs);
    },
    async listAncestorShas(request, sha) {
      const { data } = await octokit.rest.repos.listCommits({
        owner: request.owner,
        repo: request.repo,
        sha,
        per_page: ANCESTORS_TO_SEARCH + 1,
      });
      return data.map((commit) => commit.sha).filter((found) => found !== sha);
    },
    async listArtifacts(location) {
      const { artifacts } = await artifact.listArtifacts(
        location === undefined ? undefined : { findBy: location },
      );
      return artifacts;
    },
    async downloadArtifact(artifactId, destination, location) {
      await artifact.downloadArtifact(artifactId, {
        path: destination,
        findBy: location,
      });
    },
  };
}
