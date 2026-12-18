import { eq } from "drizzle-orm";
import { cache } from "react";
import { storageProfiles, storageDefault } from "@/drizzle/schema";
import { getDb } from "./db";
import { getAuthConfig, getStorageConfig } from "./env";
import { createStorage } from "./storage";
import { unseal } from "./storage-profile";

export async function defaultId() {
  const [row] = await getDb().select().from(storageDefault).where(eq(storageDefault.key, "uploads"));
  return row?.profileId ?? null;
}

export const storageFor = cache(async (id: string | null) => {
  if (id === null) return createStorage(getStorageConfig());
  const [profile] = await getDb().select().from(storageProfiles).where(eq(storageProfiles.id, id));
  if (!profile) throw Error("找不到书籍的存储配置");
  const keys = unseal(profile, getAuthConfig().secret);
  return createStorage({ ...profile, ...keys }, true);
});
