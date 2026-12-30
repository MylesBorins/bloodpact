import core, { echoNested, echoScalars, echoShape, parseManifest, type Broken, type Shape } from "./index.mjs";

const name: string = parseManifest("").name;
const big: bigint = echoScalars({
  byte: 1, short: 1, word: 1, tiny: 1, small: 1, int: 1, single: 1, big: 1n, huge: 1n,
}).big;
const shape: Shape = echoShape({ $: "Pair", _0: 1 });
if (shape !== "Dot" && shape.$ === "Circle") shape.radius.toFixed();
const value: unknown = echoNested({ shapes: ["Dot"], grid: [[1]], blobs: [new Uint8Array()], maybe: [undefined], anyValue: 1 }).anyValue;
const broken: Broken = { $: "Busy", retryAfter: 1 };
core.ping().toUpperCase();
void [name, big, value, broken];

// @ts-expect-error a string is not a boolean
core.negateBool("yes");
// @ts-expect-error the argument is required
core.negateBool();
// @ts-expect-error 64-bit integers are bigint
echoScalars({ byte: 1, short: 1, word: 1, tiny: 1, small: 1, int: 1, single: 1, big: 1, huge: 1n });
// @ts-expect-error a variant with fields is not a string
echoShape("Circle");
// @ts-expect-error not an export
core.missing();
