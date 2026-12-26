import type { JSX } from "react";
import { DraftText } from "@web/modules/website/components/draft-text";
import { EditorCard } from "@web/modules/website/components/editor-card";

export function SearchCard(): JSX.Element {
  return (
    <EditorCard id="search" title="website.cards.search" hint="website.cards.searchHint">
      <DraftText
        path="seo.title"
        label="website.fields.seoTitle"
        hint="website.fields.seoTitleHint"
      />
      <DraftText
        path="seo.description"
        label="website.fields.seoDescription"
        hint="website.fields.seoDescriptionHint"
        multiline
      />
    </EditorCard>
  );
}
