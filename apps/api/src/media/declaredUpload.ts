// A refused upload declaration, in the shape every caller already surfaces.
//
// Presign judges the declaration and process judges the stored object, but the
// person who forged nothing should read the same sentence at either end. The
// switch lives here so the two call sites cannot drift apart
// (`routes/artworkMedia.ts` and `pdfImport/presign.ts`).

import type { DeclaredUploadVerdict } from "@arcula/shared";
import { ApiError } from "../errors";

/**
 * The refusal for a declaration the allowlist or cap did not admit. `allowed`
 * is unreachable through the call sites; throwing keeps the verdict type
 * honest rather than inventing an error message for a success.
 */
export function declaredUploadRefusal(
  verdict: DeclaredUploadVerdict,
): ApiError {
  switch (verdict) {
    case "unsupported-type":
      return new ApiError("validation", "The file type is not accepted", {
        fields: { file: "unsupported type" },
      });
    case "too-large":
      return new ApiError("validation", "The file is too large", {
        fields: { file: "too large" },
      });
    case "invalid-size":
      // Not the same as too large: a zero, a fraction or a non-finite length
      // is a malformed request, and saying "too large" would send someone
      // looking for a smaller file that does not exist.
      return new ApiError("validation", "The file size is not valid", {
        fields: { file: "invalid size" },
      });
    case "allowed":
      throw new Error("A refused upload cannot be allowed");
  }
}
