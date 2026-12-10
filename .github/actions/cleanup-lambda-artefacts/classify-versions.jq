def commit_tag:
  [.tags[] | select(test("^sha-[0-9a-f]{40}$"))]
  | if length == 1 then first else null end;

def has_release_tag:
  any(.tags[]; . as $tag | ($release_tags | index($tag)) != null);

def has_default_branch_tag:
  any(.tags[]; . == $default_tag or startswith($default_branch_prefix + "-sha-"));

def has_only_commit_tags($tag):
  all(.tags[]; . == $tag or (test("^[a-z0-9-]+$") and endswith("-" + $tag)));

def belongs_to_closed_pr($tag):
  any(.tags[]; startswith("pr-" + $pull_request + "-"))
  and all(.tags[];
    . == $tag or (
      [capture("^pr-(?<number>[1-9][0-9]*)-").number] as $pr
      | ($pr | length) == 1 and ($open_pull_requests | index($pr[0])) == null
    ));

def expires($tag):
  if $tag == null or has_default_branch_tag or has_release_tag then false
  elif has_only_commit_tags($tag) | not then false
  elif $pull_request != "" then belongs_to_closed_pr($tag)
  # A SHA-only version may have been published before its branch alias.
  elif (.tags | length) == 1 then false
  else (.created_at | fromdateiso8601) < $cutoff
  end;

flatten(1)
| map({
  id,
  digest: .name,
  tags: .metadata.container.tags,
  created_at
})
| if all(.[];
    (.id | type == "number") and (.digest | test("^sha256:[0-9a-f]{64}$"))
    and (.created_at | type == "string")
    and (.tags | type == "array" and all(.[]; type == "string")))
  then map(commit_tag as $tag | . + {expire: expires($tag), commit_tag: $tag})
  else error("Unexpected GHCR version metadata")
  end
