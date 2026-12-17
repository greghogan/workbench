/** One complete record, with no ambiguous trailing fields or missing terminator. */
export function parsePreparedReceipt(text: string, identity: string) {
  const fields = text.split("\n");
  const [expected, shape, content, end] = fields;
  if (
    fields.length === 4 &&
    end === "" &&
    expected === identity &&
    shape &&
    content &&
    /^[a-f0-9]{64}$/.test(shape) &&
    /^[a-f0-9]{64}$/.test(content)
  )
    return { shape, content };
  return undefined;
}
