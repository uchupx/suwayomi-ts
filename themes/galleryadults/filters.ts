/**
 * Port of lib-multisrc/galleryadults GalleryAdultsFilters.kt (@ main).
 * GenresFilter/Genre/GenreGroup are not here: they are built from the tags map
 * that upstream fetches asynchronously (fetchFilterData), and this SDK's
 * getFilterList() is sync — see base.ts header.
 */
import { CheckBoxFilter, GroupFilter, SelectFilter, TextFilter } from "../../sdk/models.ts";

export class SortOrderFilter extends SelectFilter {
  constructor(sortOrderURIs: string[], override state: number = 0) {
    super("Sort By", sortOrderURIs, sortOrderURIs, state);
  }
}

export class FavoriteFilter extends CheckBoxFilter {
  constructor() {
    super("Show favorites only (login via WebView)", "", false);
  }
}

export class RandomEntryFilter extends CheckBoxFilter {
  constructor() {
    super("Random manga", "", false);
  }
}

export class SpeechlessFilter extends CheckBoxFilter {
  constructor() {
    super("Show speechless items only", "", false);
  }
}

export class SearchFlagFilter extends CheckBoxFilter {
  constructor(name: string, public uri: string) {
    super(name, "", true);
  }
}

export class CategoryFilters extends GroupFilter {
  constructor(flags: SearchFlagFilter[]) {
    super("Categories", flags);
  }
  get flags(): SearchFlagFilter[] {
    return this.state as SearchFlagFilter[];
  }
}

export abstract class AdvancedTextFilter extends TextFilter {}
export class TagsFilter extends AdvancedTextFilter {
  constructor() {
    super("Tags");
  }
}
export class ParodiesFilter extends AdvancedTextFilter {
  constructor() {
    super("Parodies");
  }
}
export class ArtistsFilter extends AdvancedTextFilter {
  constructor() {
    super("Artists");
  }
}
export class CharactersFilter extends AdvancedTextFilter {
  constructor() {
    super("Characters");
  }
}
export class GroupsFilter extends AdvancedTextFilter {
  constructor() {
    super("Groups");
  }
}
