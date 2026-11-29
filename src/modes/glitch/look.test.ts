import { describe, expect, it } from 'vitest';
import { glitchLook } from './look';

describe('glitchLook', () => {
  it('is full only on a GPU backend with the GPU glitch renderer enabled', () => {
    expect(glitchLook('webgpu', true)).toBe('full');
    expect(glitchLook('webgl', true)).toBe('full');
  });

  it('is lite on Canvas 2D, including after a mid-session GPU fallback', () => {
    expect(glitchLook('canvas2d', true)).toBe('lite');
    expect(glitchLook('canvas2d', false)).toBe('lite');
  });

  it('is lite on the GPU while the Canvas 2D look is still the default', () => {
    expect(glitchLook('webgpu', false)).toBe('lite');
    expect(glitchLook('webgl', false)).toBe('lite');
  });

  it('stays pending until the backend is known, so nothing flashes at startup', () => {
    expect(glitchLook('pending', true)).toBe('pending');
    expect(glitchLook('pending', false)).toBe('pending');
  });
});
