import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fields } from './types.ts';

const script = fileURLToPath(new URL('./classify.swift', import.meta.url));

export async function classify(image: Buffer, signal?: AbortSignal) {
  const output = await new Promise<string>((resolve, reject) => {
    const task = execFile('/usr/bin/swift', [script], { timeout: 60000, signal }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
    task.stdin.on('error', reject);
    task.stdin.end(image);
  });
  const subjects: string[] = JSON.parse(output);
  return {
    ...Object.fromEntries(fields.map((field) => [field, []])),
    subjects,
    description: subjects.length ? 'Thumbnail labels: ' + subjects.join(', ') : '',
    confidence: null,
    uncertainty: ['Automatic classification of one frame']
  };
}
