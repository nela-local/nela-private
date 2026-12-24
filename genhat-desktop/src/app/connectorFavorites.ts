import { create } from "zustand";

const STORAGE_KEY = "nela:connectors:favorites:v1";

function readFavoriteIds(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

function writeFavoriteIds(ids: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* ignore quota / private mode */
  }
}

type ConnectorFavoritesState = {
  ids: string[];
  toggle: (id: string) => void;
};

export const useConnectorFavorites = create<ConnectorFavoritesState>((set, get) => ({
  ids: readFavoriteIds(),
  toggle: (id) => {
    const current = get().ids;
    const ids = current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id];
    writeFavoriteIds(ids);
    set({ ids });
  },
}));

/** Tally stays first. Starred connectors follow, in catalog order. */
export function sortConnectors<T extends { id: string }>(
  providers: T[],
  favoriteIds: readonly string[],
): T[] {
  const favorite = new Set(favoriteIds);
  const index = new Map(providers.map((provider, i) => [provider.id, i]));
  return [...providers].sort((a, b) => {
    if (a.id === "tally" && b.id !== "tally") return -1;
    if (b.id === "tally" && a.id !== "tally") return 1;
    const aFav = favorite.has(a.id) ? 0 : 1;
    const bFav = favorite.has(b.id) ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    return (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0);
  });
}
