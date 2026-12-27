export default async function* failures(events) {
  for await (const { type, data } of events) {
    if (type !== "test:fail") continue;
    const error = data.details?.error?.cause ?? data.details?.error ?? {};
    yield `${JSON.stringify({ name: data.name, operator: error.operator, actual: error.actual, expected: error.expected })}\n`;
  }
}
