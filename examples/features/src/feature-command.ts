import { defineCommandWith } from "hacksh";

interface AppData {
  readonly invokedAt: string;
}

export const defineFeature = defineCommandWith<AppData>();
