/** Render limits — spec §3A.2. */
export const RENDER_LIMITS = {
  maxTemplateKb: 512,
  maxSectionMs: 200,
  maxPageMs: 2000,
  maxLoopIterations: 1000,
  maxRenderDepth: 10,
} as const;
