import { Star } from "lucide-react";

export default function ConnectorFavoriteButton({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`conn-star${active ? " is-on" : ""}`}
      aria-pressed={active}
      aria-label={active ? "Remove from favorites" : "Add to favorites"}
      title={active ? "Remove from favorites" : "Add to favorites"}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <Star size={15} fill={active ? "currentColor" : "none"} />
    </button>
  );
}
