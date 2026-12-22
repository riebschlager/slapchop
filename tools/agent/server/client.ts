import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import assert from 'node:assert/strict';
import sharp from 'sharp';

export async function connect(env: Record<string, string>) {
  const client = new Client({ name: 'study-review', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--experimental-strip-types', 'server/index.ts', ...process.argv.slice(2)],
      env
    })
  );
  async function call(name: string, args: Record<string, unknown> = {}, error = false) {
    const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    assert.equal(!!reply.isError, error, JSON.stringify(reply.content[0]).slice(0, 500));
    const data = reply.structuredContent;
    const image = reply.content.find((c) => c.type === 'image');
    const png = image && Buffer.from(image.data, 'base64');
    if (png) {
      const { info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, data.width);
      assert.equal(info.height, data.height);
    }
    if (!error)
      assert.deepEqual(JSON.parse(reply.content[0].type === 'text' ? reply.content[0].text : ''), data);
    return { data, png };
  }
  return { client, call };
}
