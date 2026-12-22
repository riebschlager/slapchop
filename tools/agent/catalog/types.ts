import type { Metrics } from './measure.ts';

export const fields = [
  'subjects',
  'references',
  'actions',
  'direction',
  'mood',
  'energy',
  'style',
  'era',
  'culture',
  'composition',
  'humor',
  'roles',
  'keywords',
  'alternates',
  'uncertainty'
] as const;
export type Notes = Record<(typeof fields)[number], string[]> & {
  description: string;
  confidence: number | null;
};
export type Asset = {
  id: string;
  bytes: number;
  aliases: string[];
  paths: string[];
  analyzer: number;
  measured?: Metrics;
  error?: string;
  vision?: { model: string; variant: string; prompt: number; analyzer: number; date: string; notes: Notes };
};
export type Manifest = {
  version: 1;
  source: string;
  folders: string[];
  assets: Asset[];
  errors: { path: string; error: string }[];
};
export type Override = Partial<Notes> & { source?: string; license?: string; credit?: string };
export type Overrides = Record<string, Override>;
