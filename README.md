# ssh-exec-mcp

MCP server for SSH command execution with credential handling designed to avoid leaking secrets in tool calls.

## Why

Most SSH tools accept a `password` argument. That is dangerous for AI agents because the password can appear in:

- tool-call arguments
- chat logs
- process command strings
- debug output

`ssh-exec-mcp` does **not** accept a password argument. Credentials are loaded from environment variables only.

## Tool

### `ssh_exec`

Execute a remote command over SSH.

Inputs:

- `command` required
- `host` optional if `SSH_HOST` is set
- `username` optional, defaults to `SSH_USERNAME` or `root`
- `port` optional, defaults to `SSH_PORT` or `22`
- `timeout` optional, defaults to `120000`
- `useKeyFile` optional explicit private key path

No `password` input exists.

## Auth

Set one of:

```bash
export SSH_PASSWORD="your-local-secret"
```

or:

```bash
export SSH_KEY_FILE="/absolute/path/to/private/key"
```

Optional defaults:

```bash
export SSH_HOST="203.0.113.10"
export SSH_USERNAME="root"
export SSH_PORT="22"
```

Password auth uses `sshpass -f` with a temporary `0600` file that is deleted after execution. The password is not placed in the MCP tool schema, command arguments, or process command string.

## OpenCode Config

```json
{
  "mcp": {
    "ssh-exec": {
      "type": "local",
      "command": ["node", "/absolute/path/to/ssh-exec-mcp/src/mcp.js"],
      "enabled": true,
      "env": {
        "SSH_HOST": "203.0.113.10",
        "SSH_USERNAME": "root",
        "SSH_PASSWORD": "set-this-locally-not-in-git"
      }
    }
  }
}
```

Do not commit real secrets.

## Requirements

- Node.js 18+
- `ssh`
- `sshpass` for password auth

Set `SSHPASS_BIN` if sshpass is not at `/opt/homebrew/bin/sshpass`.

## License

Apache-2.0
