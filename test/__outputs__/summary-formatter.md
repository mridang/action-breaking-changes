### Package `acme.auth`

| Change | What happens |
| :-- | :-- |
| Removed: [`Client.fetch`](https://example.com/repo/blob/abc123/acme/auth.py) | The method fetch was removed. Code that uses it fails. |
| Parameter made required: [`login`](https://example.com/repo/blob/abc123/acme/auth.py) | The parameter retries of the function login is now required. Calls without it fail. |
| Return type changed: [`login`](https://example.com/repo/blob/abc123/acme/auth.py) | The function login now returns list\[str\], not str. Code that expects str fails. |
| Removed: [`logout`](https://example.com/repo/blob/abc123/acme/auth.py) | The function logout was removed. Code that uses it fails. |
| Value changed: [`TIMEOUT`](https://example.com/repo/blob/abc123/acme/auth.py) | The value of the constant TIMEOUT changed from 30 to 60. Programs behave differently. |

## To review (the check passes)

### Package `acme`

| Change | What happens |
| :-- | :-- |
| Deprecated: [`Region`](https://example.com/repo/blob/abc123/src/lib.rs#L4) | The type Region is now deprecated. Plan to move away from it. |