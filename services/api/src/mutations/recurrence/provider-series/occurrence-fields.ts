type ProviderFields = Record<string, unknown>;

const readField = (event: object, field: string): unknown => Object.entries(event)
  .find(([name]) => name === field)?.[1];

const isEmptyField = (value: unknown): boolean =>
  value === null
  || value === globalThis.undefined
  || (Array.isArray(value) && value.length === 0);

const isSameField = (first: unknown, second: unknown): boolean =>
  (isEmptyField(first) && isEmptyField(second)) || Bun.deepEquals(first, second);

const pickFields = (event: object, fields: readonly string[]): ProviderFields =>
  Object.fromEntries(fields.flatMap((field) => {
    const value = readField(event, field);
    if (isEmptyField(value)) {
      return [];
    }
    return [[field, value]];
  }));

const listFieldChanges = (
  source: object | undefined,
  current: object | undefined,
  fields: readonly string[],
): ProviderFields => {
  if (!source || !current) {
    return {};
  }
  return Object.fromEntries(fields.flatMap((field) => {
    const value = readField(source, field);
    if (isSameField(value, readField(current, field))) {
      return [];
    }
    return [[field, value ?? null]];
  }));
};

export { listFieldChanges, pickFields };
export type { ProviderFields };
