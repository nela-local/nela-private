import dropbox from "../assets/connectors/dropbox.svg";
import figma from "../assets/connectors/figma.svg";
import gdrive from "../assets/connectors/gdrive.png";
import gmail from "../assets/connectors/gmail.png";
import local from "../assets/connectors/local.svg";
import onedrive from "../assets/connectors/onedrive.svg";
import tally from "../assets/connectors/tally.svg";
import telegram from "../assets/connectors/telegram.svg";

const LOGOS: Record<string, string> = {
  dropbox,
  figma,
  gdrive,
  gmail,
  local,
  onedrive,
  tally,
  telegram,
};

export default function ConnectorLogo({
  id,
  size = 26,
}: {
  id: string;
  size?: number;
}) {
  const src = LOGOS[id];
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      draggable={false}
      className="shrink-0 object-contain"
      style={{ width: size, height: size }}
    />
  );
}
