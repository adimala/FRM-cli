// Format dispatch for visualization output. Default behavior across all commands
// remains JSON so existing pipes (jq, frm coord, etc.) keep working.

export type Format = 'json' | 'tree' | 'map' | 'bars';

export function terminalWidth(fallback = 80): number {
  const cols = process.stdout.columns;
  return typeof cols === 'number' && cols > 0 ? cols : fallback;
}

export interface RenderHandlers<T> {
  json: (data: T) => void;
  tree?: (data: T) => string;
  map?: (data: T) => string;
  bars?: (data: T) => string;
}

// Dispatches to the matching renderer. If the format has no renderer for this
// command, writes a stderr warning and falls back to JSON so typos surface
// instead of being silently masked.
export function renderTo<T>(format: string, data: T, handlers: RenderHandlers<T>): void {
  const f = format as Format;
  if (f === 'json') {
    handlers.json(data);
    return;
  }
  const renderer = handlers[f];
  if (!renderer) {
    process.stderr.write(`Warning: --format ${format} not supported by this command, emitting json\n`);
    handlers.json(data);
    return;
  }
  process.stdout.write(renderer(data));
  if (!process.stdout.write('')) {
    // no-op; ensures buffer flush on some platforms
  }
}
