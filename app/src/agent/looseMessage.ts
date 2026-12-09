// Test helper: read a transcript message's fields without `any`. Every field
// (and every element) reads as another Loose value, so a test can write
// `loose(msg).content[0].text` and hand the result to expect().

export interface Loose {
  [key: string]: Loose;
  [index: number]: Loose;
}

export function loose(v: unknown): Loose {
  return v as Loose;
}
