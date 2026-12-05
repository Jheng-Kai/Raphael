import { join } from "node:path";
import { createServer } from "vite";

const app = join(import.meta.dirname, "../..");
const port = Number(process.env.BOMBADIL_PORT || 5199);
const mock = {
  name: "bombadil-mock-ipc",
  transformIndexHtml: () => [{
    tag: "script", attrs: { type: "module" }, injectTo: "head-prepend",
    children: 'import { installMock } from "/scripts/look/mock-ipc.js"; import fixture from "/scripts/look/fixture.json"; installMock(fixture, { fixture: { heavyThread: { count: 30 } } });',
  }],
};
const server = await createServer({ configFile: false, root: app, plugins: [mock], server: { host: "127.0.0.1", port, strictPort: true, hmr: false } });
await server.listen();
server.printUrls();
