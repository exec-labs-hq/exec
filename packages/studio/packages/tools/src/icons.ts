import lucide from "@iconify-json/lucide/icons.json";
import { buildIconData } from "@exec-studio/core/icons/svg";
import type { IconProvider } from "@exec-studio/core/icons";
const names = Object.keys(lucide.icons).sort();
export const localIcons: IconProvider = {
  async search(query, options) {
    const found =
      options?.prefix && options.prefix !== "lucide"
        ? []
        : names
            .filter((name) => name.includes(query.toLowerCase()))
            .map((name) => `lucide:${name}`);
    return {
      icons: found.slice(0, Math.min(options?.limit ?? 20, 200)),
      total: found.length,
      collections: { lucide: { name: "Lucide", total: names.length } },
    };
  },
  async icons(requested, size) {
    const result = new Map();
    for (const name of requested) {
      if (!name.startsWith("lucide:")) continue;
      const key = name.slice(7);
      const entry = lucide.icons[key as keyof typeof lucide.icons];
      if (entry)
        result.set(name, buildIconData(entry, "lucide", key, 24, 24, size));
    }
    return result;
  },
  async previews(requested) {
    const result = new Map<string, string>();
    for (const name of requested) {
      const entry = name.startsWith("lucide:")
        ? lucide.icons[name.slice(7) as keyof typeof lucide.icons]
        : undefined;
      if (entry)
        result.set(
          name,
          `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">${entry.body}</svg>`,
        );
    }
    return result;
  },
  async collections() {
    return [
      {
        prefix: "lucide",
        name: "Lucide",
        total: names.length,
        category: null,
        license: "ISC",
        multicolor: false,
      },
    ];
  },
  async browse(prefix) {
    return prefix === "lucide" ? names.map((name) => `lucide:${name}`) : [];
  },
};
