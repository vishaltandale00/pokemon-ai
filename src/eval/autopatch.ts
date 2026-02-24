export function applyDialogueSystemPromptPatch(source: string, systemPrompt: string): string {
  const escaped = systemPrompt
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');

  const pattern =
    /export function buildDialogueSystemPrompt\(\): string \{\s*return `[\s\S]*?`;\s*\}/m;
  const replacement = `export function buildDialogueSystemPrompt(): string {\n  return \`${escaped}\`;\n}`;
  return source.replace(pattern, replacement);
}

export function applyDialogueGenerateOptionsPatch(
  source: string,
  options: { temperature: number; maxTokens: number; timeoutMs: number },
): string {
  const pattern =
    /const DIALOGUE_GENERATE_OPTIONS = \{\s*maxTokens: \d+,\s*temperature: [\d.]+,\s*timeout: [\d_]+,\s*\} as const;/m;
  const replacement = `const DIALOGUE_GENERATE_OPTIONS = {\n  maxTokens: ${options.maxTokens},\n  temperature: ${options.temperature},\n  timeout: ${options.timeoutMs},\n} as const;`;
  return source.replace(pattern, replacement);
}
