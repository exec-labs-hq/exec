import { array, boolean, count, id, object, oneOf, text } from './schema.js';

/** Public records only: credential values never leave the native registry, just their keys. */
export const userMcpServer = object({
  id, name: id, harnessId: id, enabled: boolean, type: oneOf('stdio', 'http'),
  args: array(text), envKeys: array(text), headerKeys: array(text),
}, { command: text, url: text });
export const userMcpServersSnapshot = object({ revision: count, servers: array(userMcpServer) });
