def commit_tag:
  [.tags[] | select(test("^sha-[0-9a-f]{40}$"))]
  | if length == 1 then first else null end;

def protected_tag:
  . as $tag
  | $tag == $default_tag
    or startswith($default_branch_prefix + "-sha-")
    or ($release_tags | index($tag)) != null;

def has_only_commit_tags($tag):
  all(.tags[]; . == $tag or (test("^[a-z0-9-]+$") and endswith("-" + $tag)));

def belongs_to_closed_pr($tag):
  (.tags - [$tag]) as $aliases
  | [$aliases[] | capture("^pr-(?<number>[1-9][0-9]*)-").number] as $prs
  | ($prs | length) == ($aliases | length)
    and ($prs | index($pull_request)) != null
    and all($prs[]; . as $pr | ($open_pull_requests | index($pr)) == null);

def expires($tag):
  if $tag == null or any(.tags[]; protected_tag) then false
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
