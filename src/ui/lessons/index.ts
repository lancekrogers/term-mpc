// The lessons, in the order the menu lists them.
import { chop } from "./chop.ts";
import { drums } from "./drums.ts";
import { firstSong } from "./first-song.ts";
import type { Lesson } from "./types.ts";

export const LESSONS: Lesson[] = [firstSong, drums, chop];
