import type { PdfSettings } from "@arcula/shared";

/** The contract every option group takes: the whole draft and its setter. */
export interface PdfOptionGroupProps {
  settings: PdfSettings;
  onChange: (next: PdfSettings) => void;
}
