import { describe, expect, it, vi } from "vitest";

import { readDeliveryPart } from "./readDeliveryPart.js";

type TestPage = {
  totalBytes: number;
  base64: string;
  next: number | null;
};

const base64 = (bytes: readonly number[]) => btoa(String.fromCharCode(...bytes));
const page = (bytes: readonly number[], totalBytes: number, next: number | null): TestPage => ({
  totalBytes,
  base64: base64(bytes),
  next,
});

function reader(pages: readonly TestPage[]) {
  const offsets: number[] = [];
  const read = vi.fn(async (offset: number) => {
    offsets.push(offset);
    const page = pages[offsets.length - 1];
    if (!page) throw new Error(`Unexpected read at offset ${offset}.`);
    return page;
  });
  return { read, offsets };
}

describe("readDeliveryPart", () => {
  it("joins two uneven pages at the requested offsets without changing a byte", async () => {
    const firstBytes = [0, 1, 2, 127, 128, 255, 10];
    const secondBytes = [11, 12, 13, 14];
    const allBytes = [...firstBytes, ...secondBytes];
    const first = page(firstBytes, allBytes.length, firstBytes.length);
    const final = page(secondBytes, allBytes.length, null);
    const { read, offsets } = reader([first, final]);

    const result = await readDeliveryPart(read, allBytes.length);

    expect(read).toHaveBeenCalledTimes(2);
    expect(offsets).toEqual([0, firstBytes.length]);
    expect(result.data).toHaveLength(allBytes.length);
    expect(Array.from(result.data)).toEqual(allBytes);
    expect(result.page).toBe(final);
  });

  it("rejects a later page whose totalBytes differs from the first page", async () => {
    const { read, offsets } = reader([
      page([1, 2, 3], 5, 3),
      page([4, 5], 6, null),
    ]);

    await expect(readDeliveryPart(read, 16)).rejects.toThrow("The delivery size changed. Open it again.");
    expect(read).toHaveBeenCalledTimes(2);
    expect(offsets).toEqual([0, 3]);
  });

  it("rejects an empty page before the delivery is complete instead of reading it forever", async () => {
    const { read, offsets } = reader([
      page([1, 2, 3], 5, 3),
      page([], 5, 3),
    ]);

    await expect(readDeliveryPart(read, 16)).rejects.toThrow("The delivery could not be read completely.");
    expect(read).toHaveBeenCalledTimes(2);
    expect(offsets).toEqual([0, 3]);
  });

  it("rejects an intermediate next offset that does not equal the bytes read so far", async () => {
    for (const next of [2, 4]) {
      const { read, offsets } = reader([
        page([1, 2, 3], 5, next),
        page([4, 5], 5, null),
      ]);

      await expect(readDeliveryPart(read, 16)).rejects.toThrow("The delivery offset changed. Open it again.");
      expect(read).toHaveBeenCalledTimes(1);
      expect(offsets).toEqual([0]);
    }
  });

  it("rejects a final page whose next offset is not null", async () => {
    const { read, offsets } = reader([
      page([1, 2, 3], 5, 3),
      page([4, 5], 5, 5),
    ]);

    await expect(readDeliveryPart(read, 16)).rejects.toThrow("The delivery offset changed. Open it again.");
    expect(read).toHaveBeenCalledTimes(2);
    expect(offsets).toEqual([0, 3]);
  });
});
