import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { LATEST_PROTOCOL_VERSION, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { search } from '../catalog/search.ts';
import { Session } from './session.ts';
import { files, aspects, filename, id, stem, Problem } from './files.ts';
import { board, imageBudget } from './images.ts';
import { edit, analyze, capabilities, operations, EditError } from './adapter.ts';
import { exportAnimation, exportShape, type Progress } from './export.ts';

const info = { name: 'slapchop', version: '0.3.0' };
const server = new McpServer(info);
const session = new Session();
const disk = await files().catch((e) => {
  console.error(
    e instanceof Problem
      ? e.message
      : 'Check SLAP_SOURCE, SLAP_CATALOG, SLAP_IMPORT and SLAP_OUTPUT permissions and canonical paths'
  );
  process.exit(1);
});
const result = (data: Record<string, unknown>): CallToolResult => ({
  structuredContent: data,
  content: [{ type: 'text', text: JSON.stringify(data) }]
});
function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (args: z.output<z.ZodObject<S>>, signal: AbortSignal, progress: Progress) => Promise<CallToolResult>,
  studio = false
) {
  const schema = z.strictObject(shape);
  server.registerTool(name, { description, inputSchema: schema }, async (args, extra) => {
    try {
      const execute = (signal = extra.signal) => {
        extra.signal.throwIfAborted();
        const progressToken = extra._meta?.progressToken;
        const report: Progress = async (progress, message) => {
          if (progressToken === undefined) return;
          await extra.sendNotification({
            method: 'notifications/progress', params: { progressToken, progress, total: 3, message }
          });
        };
        return run(schema.parse(args), signal, report);
      };
      return studio ? await session.run(extra.signal, execute, name === 'export_animation' ? 120000 : 45000) : await execute();
    } catch (e) {
      if (e instanceof EditError) return { ...result(e.details), isError: true };
      const message =
        e instanceof Problem
          ? e.message
          : studio
          ? 'Studio operation failed. Check get_status, output permissions and project compatibility.'
          : 'Check catalog files, annotations and filters. Contrast needs a chromatic reference.';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
}
const visual = {
  artifact: z.boolean().default(false).describe('Also save PNG under output'),
  inline: z.boolean().default(true)
};
async function picture(
  meta: Record<string, unknown>,
  inputs: Buffer[],
  labels: string[],
  size: number,
  options: { artifact?: boolean; inline?: boolean },
  columns?: number
) {
  const { data, width, height } = await board(inputs, labels, size, columns);
  const artifact = options.artifact || !options.inline ? await disk.write('preview', data) : undefined;
  const response = result({ ...meta, width, height, bytes: data.length, artifact });
  if (options.inline)
    response.content.push({ type: 'image', mimeType: 'image/png', data: data.toString('base64') });
  return response;
}

const mode = {
  mode: 'symmetry',
  aspects,
  coordinates: 'center origin, right/down positive, short side 1080',
  operations: ['create_project', 'get_project', 'apply_edits', 'undo', 'redo', 'analyze_loop',
    'duplicate_project', 'switch_project', 'list_projects', 'compare_variations', 'render_frame',
    'render_contact_sheet', 'export_animation', 'save_project', 'open_project', 'close_project'],
  previews: 'PNG frame or 1–9 samples in seconds',
  animationExport: ['gif', 'webm VP9'],
  limits: { branches: 6, historySteps: 12, historyMiBPerBranch: 32, exportTimeoutSeconds: 120, imageBudget, projectMiB: 16, layers: 16, decodedMiPixels: 48, studioTimeoutSeconds: 45 }
};
tool(
  'get_status',
  'Check session health, renderer, last loss and catalog without launching Chromium.',
  {},
  async () => {
    const catalog = await disk
      .stats()
      .catch(() => ({ available: false, reason: 'Check source identity and manifest' }));
    return result({
      ...info,
      latestProtocol: LATEST_PROTOCOL_VERSION,
      browser: session.status(),
      catalog,
      mode
    });
  }
);
tool('list_modes', 'List modes available over MCP.', {}, async () => result({ modes: [mode.mode] }));
tool(
  'describe_mode',
  'Show canvas units, document and preview limits.',
  { mode: z.literal('symmetry'), topic: z.enum(['editing','layer','symmetry','motion','effects']).optional() },
  async ({ topic }) => result(topic ? { [topic]: capabilities[topic] } : { ...mode, ...capabilities })
);
tool('get_catalog_stats', 'Count searchable, excluded and annotated assets.', {}, async () =>
  result(await disk.stats())
);

const term = z.string().trim().min(1).max(80).optional();
const numeric = z.number().nonnegative().optional();
const fraction = z.number().min(0).max(1).optional();
const filters = z
  .strictObject({
    transparent: z.boolean().optional(),
    discontinuity: z.boolean().optional(),
    color: term,
    minMotion: numeric,
    maxMotion: numeric,
    maxCoverage: fraction,
    maxLuminance: fraction,
    minDuration: numeric,
    maxDuration: numeric,
    mood: term,
    roles: term,
    subjects: term,
    style: term
  })
  .optional();
type Library = Awaited<ReturnType<typeof disk.library>>;
async function shortlist(
  lib: Library,
  ids: string[],
  size: number,
  options: Parameters<typeof picture>[4],
  meta: Record<string, unknown>
) {
  const images = [];
  for (const key of ids) {
    await lib.verify(key);
    images.push(await lib.image(key, 'thumb'));
  }
  return picture(
    meta,
    images,
    ids.map((key, i) => i + 1 + ' ' + key.slice(0, 8)),
    size,
    options
  );
}
tool(
  'search_assets',
  'Rank GIFs by brief or complementary hue × motion difference from contrast ID. Duration in ms. Set preview for a labeled top six.',
  {
    text: z.string().max(500).optional(),
    filters,
    contrast: id.optional(),
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(20).default(5),
    preview: z.boolean().default(false),
    ...visual
  },
  async (args) => {
    const lib = await disk.library();
    const hits = search(lib.assets, lib.notes, args);
    const items = hits.items.map((hit) => ({
      ...hit,
      annotation: lib.notes[hit.id]?.description ? 'manual' : hit.description ? 'automated' : undefined
    }));
    const meta = { ...hits, items };
    return args.preview && items.length
      ? shortlist(
          lib,
          items.slice(0, 6).map((h) => h.id),
          192,
          args,
          meta
        )
      : result(meta);
  }
);
tool(
  'preview_assets',
  'Compare GIF thumbnails in ID order. Labels show position and SHA prefix.',
  {
    ids: z.array(id).min(1).max(9),
    size: z.int().min(120).max(256).default(192),
    ...visual
  },
  async (args) => shortlist(await disk.library(), args.ids, args.size, args, { ids: args.ids })
);
tool(
  'inspect_asset',
  'Check current GIF identity, measurements, separate annotations and timed sheet (ms).',
  {
    id,
    view: z.enum(['sheet', 'thumb', 'none']).default('sheet'),
    size: z.int().min(192).max(896).default(672),
    ...visual
  },
  async (args) => {
    const lib = await disk.library();
    const a = await lib.verify(args.id);
    const { delays, ...measured } = a.measured;
    const { source, credit, license, ...manual } = lib.notes[a.id] ?? {};
    const meta = {
      id: a.id,
      measured,
      thumbMs: delays.slice(0, measured.thumb).reduce((a, b) => a + b, 0),
      manual,
      automated: a.vision?.notes
    };
    return args.view === 'none'
      ? result(meta)
      : picture(meta, [await lib.image(a.id, args.view)], [], args.size, args);
  }
);

const ref = { projectId: z.uuid(), expectedRevision: z.int().positive() };
tool(
  'create_project',
  'Start a blank Symmetry project. Close the active project first.',
  {
    aspect: z.enum(aspects).default('9:16'), name: stem.optional()
  },
  async (a) => result(await session.create(a.aspect, undefined, a.name)),
  true
);
tool(
  'get_project',
  'Inspect active revision and compact layer settings.',
  {},
  async () => result(session.get({})),
  true
);
tool(
  'open_project',
  'Open a supported Symmetry study by basename from output or configured import directory.',
  {
    filename,
    directory: z.enum(['output', 'import']).default('output')
  },
  async (a) => result(await session.create('9:16', await disk.read(a.filename, a.directory === 'import'), a.filename.split('.')[0])),
  true
);
tool(
  'save_project',
  'Save a new self-contained .slapchop with a unique suffix.',
  {
    ...ref,
    stem: stem.default('study')
  },
  async ({ stem, ...r }, signal) => result(await session.save(r, data => disk.write(stem, data, undefined, signal))),
  true
);
tool(
  'close_project',
  'Release active document. Explicit discard required for unsaved work.',
  {
    ...ref,
    discard: z.boolean().default(false)
  },
  async (a) => result(await session.close(a, a.discard)),
  true
);
tool(
  'reset_session',
  'Stop Chromium and clear all branches. Unsaved work requires discard:true.',
  {
    discard: z.boolean().default(false)
  },
  async (a) => {
    if (session.list().some(p => !p.saved) && !a.discard) throw new Problem('Save or pass discard:true');
    await session.reset();
    return result(session.status());
  },
  true
);
const seconds = z.number().min(0).max(86400);
async function render(
  args: {
    projectId?: string;
    expectedRevision?: number;
    layerId?: string;
    size?: number;
    inline?: boolean;
    artifact?: boolean;
  },
  times: number[],
  sheet: boolean
) {
  const frames = await session.frames(args, times, args.layerId);
  return picture(
    {
      projectId: args.projectId,
      revision: args.expectedRevision, layerId: args.layerId,
      seconds: times,
      backend: session.status().backend
    },
    frames,
    sheet ? times.map((t) => t.toFixed(3) + ' s') : [],
    args.size,
    args
  );
}
tool(
  'render_frame',
  'Render one PNG at explicit seconds. Size is longest edge in pixels.',
  {
    ...ref, layerId: z.uuid().optional(),
    seconds,
    size: z.int().min(128).max(960).default(540),
    ...visual
  },
  async (a) => render(a, [a.seconds], false),
  true
);
tool(
  'render_contact_sheet',
  'Render explicit seconds or uniform samples over duration (excludes endpoint). Optional layerId solos even a hidden layer. Size is tile long edge.',
  {
    ...ref,
    layerId: z.uuid().optional(),
    seconds: z.array(seconds).min(1).max(9).optional(),
    duration: z.number().positive().max(86400).optional(),
    samples: z.int().min(1).max(9).default(9),
    size: z.int().min(160).max(384).default(256),
    ...visual
  },
  async a => {
    if (!!a.seconds === !!a.duration) throw new Problem('Choose seconds or duration for uniform samples.');
    return render(a, a.seconds ?? Array.from({ length: a.samples }, (_, i) => i * a.duration / a.samples), true);
  },
  true
);

tool('apply_edits', 'Apply an ordered Symmetry batch atomically. Use describe_mode for valid operations and patches. Later batches target returned UUIDs.',
  // Publish the exact schema, but let edit() parse operations so callers get
  // indexed recovery details even on out-of-range or unknown patch fields.
  { ...ref, operations: z.unknown().meta(z.toJSONSchema(operations, { target: 'draft-7' })) }, async (a, signal) => {
    const json = session.json(a);
    let library: Library;
    const next = await edit(json, session.template(), a.operations, async key => {
      signal.throwIfAborted();
      library ??= await disk.library();
      return library.bytes(key);
    });
    return result({ ...await session.commit(a, 'edit', next.json), refs: next.refs });
  }, true);
for (const action of ['undo', 'redo'] as const)
  tool(action, action + ' one batch on the active branch. Returns a fresh revision.', ref,
    async a => result(await session.commit(a, action)), true);

tool('analyze_loop', 'Check source and modulation periods against duration in seconds. Inspect the seam visually too.',
  { ...ref, duration: z.number().positive().max(86400) },
  async a => result({ projectId: a.projectId, revision: a.expectedRevision,
    ...analyze(session.json(a), a.duration, session.get(a).layers) }), true);

tool('duplicate_project', 'Fork and activate an independent variation with empty history. Source stays open.',
  { ...ref, name: stem.default('Variation') }, async a => result(session.duplicate(a, a.name)), true);
tool('list_projects', 'List branches, active marker and history depths.', {},
  async () => result({ projects: session.list() }), true);
tool('switch_project', 'Activate the target reference without discarding any changes.', ref,
  async a => result(await session.switch(a)), true);
tool('compare_variations', 'Columns are branches A–C in request order. Rows are matched times in seconds.',
  { projects: z.array(z.strictObject(ref)).min(2).max(3), seconds: z.array(seconds).min(1).max(3),
    size: z.int().min(160).max(384).default(256), ...visual },
  async a => {
    const columns = [];
    const projects = [];
    for (const [i, project] of a.projects.entries()) {
      const frames = await session.frames(project, a.seconds, undefined, true);
      columns.push(frames);
      projects.push({ label: 'ABC'[i], projectId: project.projectId, revision: project.expectedRevision,
        backend: session.status().backend, name: session.list().find(p => p.projectId === project.projectId).name });
    }
    return picture({ projects, seconds: a.seconds }, a.seconds.flatMap((_, i) => columns.map(c => c[i])),
      a.seconds.flatMap(t => projects.map(p => p.label + ' ' + t.toFixed(3) + 's')), a.size, a, projects.length);
  }, true);
tool('export_animation', 'Encode the referenced revision locally at i × duration / frames, excluding the endpoint.',
  { ...ref, ...exportShape }, async (a, signal, report) => {
    await report(0, 'Loading the reviewed revision');
    const output = await exportAnimation(await session.activePage(a), disk, a, signal, report);
    return result({ projectId: a.projectId, revision: a.expectedRevision, ...output });
  }, true);

const stop = async () => {
  await session.shutdown();
  await server.close();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.stdin.once('end', stop);
await server.connect(new StdioServerTransport());
