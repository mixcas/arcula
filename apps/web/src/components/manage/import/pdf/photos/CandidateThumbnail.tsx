import React, { useState } from "react";
import { Box, Image } from "@mantine/core";
import { IconPhotoOff } from "@tabler/icons-react";

interface CandidateThumbnailProps {
  /** The staged review thumbnail's URL, or null when none is known. */
  src: string | null;
  /** The candidate's name; the image is the only thing that names it here. */
  name: string;
  size?: number;
}

/**
 * One candidate photo's small preview.
 *
 * A missing URL, or one the proxy refuses (a collaborator's staging prefix
 * after a reload), renders a neutral placeholder rather than a broken image:
 * the photo still exists and is still assignable, so the cell must not read as
 * an error. The placeholder keeps the candidate's name as its accessible name
 * so keyboard and screen-reader navigation still reaches it.
 */
const CandidateThumbnail: React.FC<CandidateThumbnailProps> = ({
  src,
  name,
  size = 40,
}) => {
  // A failure belongs to one URL: a new candidate or a new preview URL starts
  // clean, without an effect resetting state after a render.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = src !== null && failedSrc === src;

  if (src === null || failed) {
    return (
      <Box
        role="img"
        aria-label={`${name} — preview unavailable`}
        w={size}
        h={size}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flex: "0 0 auto",
          borderRadius: 4,
          background: "var(--mantine-color-gray-1)",
          color: "var(--mantine-color-gray-6)",
        }}
      >
        <IconPhotoOff size={Math.round(size / 2)} aria-hidden />
      </Box>
    );
  }

  return (
    <Image
      src={src}
      alt={name}
      w={size}
      h={size}
      fit="cover"
      radius="sm"
      loading="lazy"
      style={{ flex: "0 0 auto" }}
      onError={() => setFailedSrc(src)}
    />
  );
};

export default CandidateThumbnail;
