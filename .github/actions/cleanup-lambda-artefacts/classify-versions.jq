def commit_tag:
  [.tags[] | select(test("^sha-[0-9a-f]{40}$"))]
  | if length == 1 then first else null end;

def has_release_tag:
  any(.tags[]; . as $tag | ($release_tags | index($tag)) != null);

def has_only_commit_tags($tag):
  all(.tags[]; . == $tag or (test("^[a-z0-9-]+$") and endswith("-" + $tag)));

def expires($tag):
  if $tag == null or $tag == $default_tag or has_release_tag then false
  else (.created_at | fromdateiso8601) < $cutoff and has_only_commit_tags($tag)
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
