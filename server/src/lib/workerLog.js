/**
 * Structured JSON logger for background-worker processes (Slice 8).
 *
 * One JSON object per line: stable `event` name plus machine-readable
 * fields, so log pipelines can filter by event/tick/sweep and alert on
 * absence (heartbeat) without parsing prose. Every line carries the
 * service, the entry point that produced it (`standalone-worker` vs the
 * web process's inline worker), and the process instance id.
 *
 * Fields whose names look secret-shaped are dropped defensively; callers
 * must still only pass allowlisted fields (ids, counts, statuses).
 */
const SECRET_FIELD_PATTERN = /(secret|password|token|authorization|cookie)/i;

export function sanitizeLogFields(fields = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (SECRET_FIELD_PATTERN.test(key)) continue;
    if (value === undefined) continue;
    clean[key] = value;
  }
  return clean;
}

export function createWorkerLogger({
  service = 'nomnom-worker',
  entryPoint = 'standalone-worker',
  instanceId = null,
  sink = console,
  baseFields = {},
} = {}) {
  function emit(level, fields, message) {
    const line = {
      ts: new Date().toISOString(),
      level,
      service,
      entryPoint,
      ...(instanceId ? { instanceId } : {}),
      ...sanitizeLogFields(baseFields),
      ...sanitizeLogFields(fields),
      msg: message ?? fields?.event ?? '',
    };
    const write =
      level === 'error' ? sink.error ?? sink.log : level === 'warn' ? sink.warn ?? sink.log : sink.log;
    write.call(sink, JSON.stringify(line));
    return line;
  }

  const logger = {
    info(fields, message) {
      return emit('info', fields, message);
    },
    warn(fields, message) {
      return emit('warn', fields, message);
    },
    error(fields, message) {
      return emit('error', fields, message);
    },
    child(extraFields = {}) {
      return createWorkerLogger({
        service,
        entryPoint,
        instanceId,
        sink,
        baseFields: { ...baseFields, ...sanitizeLogFields(extraFields) },
      });
    },
  };
  return logger;
}

/** Short per-process id: hostname + pid keeps it readable in log streams. */
export function defaultInstanceId(hostname = '') {
  const host = String(hostname || 'localhost').slice(0, 32);
  return `${host}:${process.pid}`;
}
