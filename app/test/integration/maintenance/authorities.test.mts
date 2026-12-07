import { expect, test } from "vitest";
import {
  activeNodePublishers,
  authorityChanges,
  publisherBlocks,
} from "../../../../scripts/maintenance/authorities.mjs";

const current = "AB".repeat(20);
const other = "1B".repeat(20);
const withdrawn = "CC".repeat(20);
const certificate = (id: string) => "[key](./keys/" + id + ".asc)";
const block = (...keys: string[]) =>
  ["<!-- Active releasers keys -->", ...keys.map(certificate), "<!-- /Active releasers keys -->"].join("\n");

test("active authority inventory separates locally missing and retired identities", () => {
  const active = activeNodePublishers(block(other, current) + "\n" + certificate(withdrawn));
  expect(active).toEqual([other, current]);
  expect(authorityChanges(active, [current, withdrawn])).toContain(other);
  expect(authorityChanges(active, [current, withdrawn])).toContain(withdrawn);
  expect(authorityChanges(active, [current, withdrawn])).not.toContain(current);
  expect(authorityChanges(active, active)).toBe("");
});

test.each([
  block(),
  block(other, other),
  block("01234567"),
  block(current) + block(other),
  block(current, "../keys"),
  block(current).replace(".asc", ".gpg"),
])("ambiguous or incomplete publisher documents fail closed (%#)", (value) => {
  expect(() => activeNodePublishers(value)).toThrow(/keys|key list|inventory/);
});

test("publisher directories accept explanatory text but reject partial and empty certificates", () => {
  const armor = "-----BEGIN PGP PUBLIC KEY BLOCK-----\nexample\n-----END PGP PUBLIC KEY BLOCK-----";
  expect(publisherBlocks("intro\n" + armor + "\ntext\n" + armor).toString()).toBe(armor + "\n" + armor + "\n");
  for (const invalid of ["", armor.slice(1), armor.slice(0, -1), armor + "-----BEGIN PGP PUBLIC KEY BLOCK-----"]) {
    expect(() => publisherBlocks(invalid)).toThrow(/roster/);
  }
});
