import { convexAuth } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { Scrypt } from "lucia";

/*
 * Password hashing. Convex Auth's default (Lucia's pure-JS Scrypt) runs inside
 * a mutation and began exceeding the 1s mutation limit, so every sign-in
 * failed. PBKDF2 via Web Crypto runs natively and well under the limit.
 * Hashes made before this change are still Scrypt and verify the old way
 * (which may time out): reset the password once to store a PBKDF2 hash.
 */
const PBKDF2_PREFIX = "pbkdf2-sha512$";
const PBKDF2_ITERATIONS = 210_000; // OWASP minimum for PBKDF2-HMAC-SHA512

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt, iterations }, key, 512);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string) {
  if (!stored.startsWith(PBKDF2_PREFIX)) return new Scrypt().verify(stored, password);
  const [iterations, salt, expected] = stored.slice(PBKDF2_PREFIX.length).split("$");
  const actual = toHex(await pbkdf2(password, fromHex(salt), Number(iterations)));
  let diff = actual.length ^ expected.length; // constant-time compare
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * Single-owner authentication.
 *
 * There is exactly one admin account and it is created out-of-band with
 * `npx convex run seed:createAdmin`. Public sign-up is switched off here:
 * the Password provider calls `profile` for every flow, and we refuse
 * everything except "signIn". Password reset is not configured either, so the
 * only thing a visitor can do is sign in to the seeded account.
 */
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    Password({
      crypto: { hashSecret: hashPassword, verifySecret: verifyPassword },
      profile(params) {
        if (params.flow !== "signIn") {
          throw new Error("This site does not accept new accounts.");
        }
        const email = String(params.email ?? "")
          .trim()
          .toLowerCase();
        return { email };
      },
    }),
  ],
});
