/**
 * Renders a campaign template for one recipient (FR-11). Only the placeholders the ingest
 * can guarantee are substituted; an unknown placeholder is left visible rather than
 * rendered as "undefined", so a bad template is obvious in the output instead of silent.
 */
const PLACEHOLDER = /{{\s*([\w.]+)\s*}}/g;

export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(PLACEHOLDER, (match, key: string) => values[key] ?? match);
}
