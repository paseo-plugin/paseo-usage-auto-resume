import { useSettings } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { providerSettings } from "../shared/settings";
import type { TimeFormat } from "./format";
import { getTimeFormat, setTimeFormat } from "./time-format";

/**
 * The clock style chosen in Settings. Until the setting loads, or when it cannot be read, times
 * follow the device ("auto") instead of blocking the surface.
 */
export function useTimeFormat(): TimeFormat {
  const settings = useSettings(providerSettings);
  const format = settings.status === "ready" ? settings.values.timeFormat : getTimeFormat();
  useEffect(() => setTimeFormat(format), [format]);
  return format;
}
