import { readFileSync } from 'node:fs';

// Reuse Castle's prompts, tool definitions, validation and proposal rules, while
// leaving credentials and HTTP calls entirely in n8n's HTTP Request node.
export function assistantSource(gs) {
  const section = (from, to) => {
    const start = gs.indexOf(from);
    const end = gs.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`Missing Castle Assistant section ${from}`);
    return gs.slice(start, end);
  };
  let requests = 0;
  const rules = [
    section('function castleAiQuery(', 'function castleAiProgress('),
    section('function castleAiReportFormat(', '// One append-only row per allocation')
  ].join('\n')
    .replace(/^[ \t]*(?:var props=PropertiesService\.|var apiKey=props\.|if\(!apiKey\)).*$/gm, '')
    .replaceAll('castleAiBudget(props);', '') // Reserved once by the workflow before the first call.
    .replaceAll("props.getProperty('CASTLE_AI_MODEL')", 'model')
    .replace(/^( *)try *\{ *response=UrlFetchApp\.fetch\(.*payload:JSON\.stringify\((.*)\)\}\); *\}\r?\n +catch.*$/gm,
      (_, indent, payload) => {
        requests++;
        return `${indent}response=nextResponse(${payload});\n${indent}if (!response) return;`;
      });
  if (requests !== 2 || /PropertiesService|CacheService|UrlFetchApp|apiKey|OPENAI_API_KEY|castleAiBudget/.test(rules)) {
    throw new Error('Castle Assistant service calls changed. Update the n8n adapter before building.');
  }
  const wrapper = readFileSync(new URL('./lib/assistant.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  return wrapper.replace('/* CASTLE_AI_RULES */', () => rules);
}
