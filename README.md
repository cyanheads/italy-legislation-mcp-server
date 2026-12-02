<h1>@cyanheads/italy-legislation-mcp-server</h1>

[![npm version](https://img.shields.io/npm/v/@cyanheads/italy-legislation-mcp-server)](https://www.npmjs.com/package/@cyanheads/italy-legislation-mcp-server)

Search Italian state legislation, read articles by date, and trace amendments via MCP. STDIO or Streamable HTTP.

## Run

```sh
npx -y @cyanheads/italy-legislation-mcp-server
```

For Streamable HTTP, the default endpoint is `http://127.0.0.1:3010/mcp`.

```sh
MCP_TRANSPORT_TYPE=http npx -y @cyanheads/italy-legislation-mcp-server
```

## License

[Apache-2.0](LICENSE)
