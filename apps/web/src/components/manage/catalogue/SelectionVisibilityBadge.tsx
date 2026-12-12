import React from "react";
import { Badge } from "@mantine/core";

interface SelectionVisibilityBadgeProps {
  isPublic: boolean;
  isPasswordProtected?: boolean;
}

/**
 * What a member calls a Selection's audience, as a badge.
 *
 * The words and the colour are the whole contract and have exactly one home:
 * the table's visibility column and every card read them from here, so the two
 * layouts cannot drift. A Selection is Private until it is published; once it
 * is, a password is what makes it Protected rather than Public.
 */
const SelectionVisibilityBadge: React.FC<SelectionVisibilityBadgeProps> = ({
  isPublic,
  isPasswordProtected,
}) => {
  const word = !isPublic
    ? "Private"
    : isPasswordProtected === true
      ? "Protected"
      : "Public";
  return (
    <Badge variant="light" color={isPublic ? "green" : "gray"}>
      {word}
    </Badge>
  );
};

export default SelectionVisibilityBadge;
