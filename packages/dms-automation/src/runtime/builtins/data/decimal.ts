import { type DataValue } from "../../../types/dataValue";
import { isBoolean, isNumber, isString } from "../../../types/guards";

/** Decimal notation only: "0x10", "0b1" or "Infinity" stay text. */
const DECIMAL = /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i;

/** The number a value stands for: a number, or text written as a decimal. */
export function numberOf(value: DataValue): number | undefined {
  if (isNumber(value)) return Number.isFinite(value) ? value : undefined;
  if (!isString(value) || !DECIMAL.test(value.trim())) return undefined;
  return Number(value);
}

/**
 * A node's input as a number. Text written as a decimal counts (payload values
 * often are text), and true and false as 1 and 0; anything else fails the node
 * by name rather than computing with NaN, which the run log shows as an empty
 * value.
 */
export function operand(id: string, port: string, value: DataValue): number {
  const n = isBoolean(value) ? Number(value) : numberOf(value);
  if (n === undefined) {
    const shown =
      value === null || value === undefined ? "empty" : JSON.stringify(value);
    throw new Error(`${id}: ${port} is not a number (${shown})`);
  }
  return n;
}

/** A decimal as written: `sign` × 0.`digits` × 10^`power`, no digit for zero. */
interface Decimal {
  sign: number;
  digits: string;
  power: number;
}

function decimalOf(text: string): Decimal {
  const [, minus, mantissa = "", exponent = "0"] =
    DECIMAL.exec(text.trim()) ?? [];
  const [whole = "", fraction = ""] = mantissa.split(".");
  const written = whole + fraction;
  const significant = written.replace(/^0+/, "");
  return {
    sign: significant === "" ? 0 : minus === "-" ? -1 : 1,
    digits: significant,
    power:
      whole.length - (written.length - significant.length) + Number(exponent),
  };
}

/**
 * Where a decimal text stands against another: -1, 0 or 1. Read from their
 * digits, so two numbers too long, too large or too small for a JavaScript
 * number are still told apart.
 */
export function decimalOrder(a: string, b: string): number {
  const [x, y] = [decimalOf(a), decimalOf(b)];
  if (x.sign !== y.sign) return Math.sign(x.sign - y.sign);
  if (x.sign === 0) return 0;
  if (x.power !== y.power) return x.power > y.power ? x.sign : -x.sign;
  const length = Math.max(x.digits.length, y.digits.length);
  const xDigits = x.digits.padEnd(length, "0");
  const yDigits = y.digits.padEnd(length, "0");
  if (xDigits === yDigits) return 0;
  return xDigits > yDigits ? x.sign : -x.sign;
}
