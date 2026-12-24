import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TIMESTAMP_URL,
  SIGNATURE_PROBE_PATHS_ENV,
  parseSignatureProbe,
  signatureProbeEnv,
  signatureProblem,
  signtoolSignArgv,
  tauriWindowsSigningConfig,
  windowsSigningOptions,
} from "../scripts/windowsSigning";

const thumbprint = "E17968D3A1A7D2CFF2BF8E830E921258DA6A021B";
const signing = { thumbprint, timestampUrl: DEFAULT_TIMESTAMP_URL };

describe("Windows build signing", () => {
  test("is off unless a thumbprint is passed, and always timestamps", () => {
    expect(windowsSigningOptions(["--community-config", "x.json"])).toBeNull();
    expect(windowsSigningOptions(["--sign-thumbprint", thumbprint.toLowerCase()])).toEqual(signing);
    expect(windowsSigningOptions(["--sign-thumbprint", thumbprint, "--timestamp-url", "http://ts.example/rfc3161"]))
      .toEqual({ thumbprint, timestampUrl: "http://ts.example/rfc3161" });
  });

  test("refuses malformed or repeated options", () => {
    expect(() => windowsSigningOptions(["--sign-thumbprint"])).toThrow();
    expect(() => windowsSigningOptions(["--sign-thumbprint", "--timestamp-url"])).toThrow();
    expect(() => windowsSigningOptions(["--sign-thumbprint", "abc"])).toThrow();
    expect(() => windowsSigningOptions(["--sign-thumbprint", thumbprint, "--sign-thumbprint", thumbprint])).toThrow();
    expect(() => windowsSigningOptions(["--timestamp-url", DEFAULT_TIMESTAMP_URL])).toThrow();
    expect(() => windowsSigningOptions(["--sign-thumbprint", thumbprint, "--timestamp-url", "ftp://x"])).toThrow();
  });

  test("hands Tauri an RFC 3161 SHA-256 signing overlay and signtool a stamped command", () => {
    expect(JSON.parse(tauriWindowsSigningConfig(signing))).toEqual({ bundle: { windows: {
      certificateThumbprint: thumbprint, digestAlgorithm: "sha256", timestampUrl: DEFAULT_TIMESTAMP_URL, tsp: true,
    } } });
    expect(signtoolSignArgv("C:\\sdk\\signtool.exe", signing, "C:\\r\\a.exe")).toEqual([
      "C:\\sdk\\signtool.exe", "sign", "/sha1", thumbprint, "/s", "My", "/fd", "sha256",
      "/tr", DEFAULT_TIMESTAMP_URL, "/td", "sha256", "C:\\r\\a.exe",
    ]);
  });

  test("accepts only the expected, timestamped, intact signer", () => {
    const [selfSigned, trusted, unsigned, tampered, unstamped, other, foreignUntrusted] = parseSignatureProbe([
      `C:\\a.exe|UnknownError|${thumbprint.toLowerCase()}|1|1`,
      `C:\\b.exe|Valid|${thumbprint}|0|1`,
      "C:\\c.exe|NotSigned||0|0",
      `C:\\d.exe|HashMismatch|${thumbprint}|1|1`,
      `C:\\e.exe|Valid|${thumbprint}|0|0`,
      "C:\\f.exe|Valid|0000000000000000000000000000000000000000|0|1",
      `C:\\g.exe|UnknownError|${thumbprint}|0|1`,
      "",
    ].join("\r\n"));
    if (!selfSigned || !trusted || !unsigned || !tampered || !unstamped || !other || !foreignUntrusted)
      throw Error('The signature probe did not return every fixture.');
    expect(signatureProblem(selfSigned, signing)).toBeNull();
    expect(signatureProblem(trusted, signing)).toBeNull();
    expect(signatureProblem(unsigned, signing)).toContain("nobody");
    expect(signatureProblem(tampered, signing)).toContain("HashMismatch");
    expect(signatureProblem(unstamped, signing)).toContain("no timestamp");
    expect(signatureProblem(other, signing)).toContain("signed by");
    // A CA-issued signer whose chain does not verify is not the self-signed development case.
    expect(signatureProblem(foreignUntrusted, signing)).toContain("UnknownError");
  });

  test("does not hand Windows PowerShell 5.1 the PowerShell 7 module path", () => {
    const env = signatureProbeEnv({ PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules", Path: "C:\\Windows" }, ["C:\\a.exe", "C:\\b.exe"]);
    expect(Object.keys(env).some(key => key.toLowerCase() === "psmodulepath")).toBe(false);
    expect(env.Path).toBe("C:\\Windows");
    expect(env[SIGNATURE_PROBE_PATHS_ENV]).toBe("C:\\a.exe|C:\\b.exe");
    expect(Object.keys(signatureProbeEnv({ PSMODULEPATH: "x" }, [])).includes("PSMODULEPATH")).toBe(false);
  });
});
