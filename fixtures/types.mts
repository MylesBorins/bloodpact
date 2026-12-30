import types, {
  array, echoNested, echoOptions, echoPairs, echoScalars, echoShape, inspect, pageOf, reverse, sum,
  type BloodError, type Broken, type DrawOptions, type ImageError, type Rejected, type Shape,
} from "./index.mjs";

const scalars = { byte: 1, short: 1, word: 1, tiny: 1, small: 1, int: 1, single: 1, big: 1n, huge: 1n };
const big: bigint = echoScalars(scalars).big;
const shape: Shape = echoShape({ $: "pair", _0: 1 });
if (shape !== "dot" && shape.$ === "circle") shape.radius.toFixed();
const value: unknown = echoNested({ shapes: ["dot"], grid: [[1]], blobs: [new Uint8Array()], maybe: [undefined], anyValue: 1 }).anyValue;
const broken: Broken = { $: "tooBusy", retryAfter: 1, zone: "a" };
const encoded: string = reverse(new Uint8Array([1])).toString("base64");
const options: DrawOptions = echoOptions();
const scale: number = echoOptions({ fit: "fillAll" }).scale;
const pair: [number, string] = echoPairs([[1, "a"]])[0];
const next: number | undefined = pageOf(["a"]).next;
const numbers: number[] = array();
inspect(new Uint8Array());
types.negate(true);
const total: number = await sum([1]);
function describe(err: BloodError<"types.Rejected", "rejected", Rejected> | BloodError<"image.Error", "malformed", ImageError>): string {
  return err.code === "rejected" ? err.value.message : typeof err.value;
}
void [big, value, broken, encoded, options, scale, pair, next, numbers, total, describe];

// @ts-expect-error a string is not a boolean
types.negate("yes");
// @ts-expect-error the argument is required
types.negate();
// @ts-expect-error 64-bit integers are bigint
echoScalars({ ...scalars, big: 1 });
// @ts-expect-error a variant with fields is not a string
echoShape("circle");
// @ts-expect-error not one of the choices
echoOptions({ fit: "contain" });
// @ts-expect-error not an export
types.missing();
// @ts-expect-error async functions return a promise
const wrong: number = sum([1]);
