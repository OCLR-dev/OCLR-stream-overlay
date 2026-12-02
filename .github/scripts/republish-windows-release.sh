#!/usr/bin/env bash
set -euo pipefail

tag=$1
shift
files=("$@")
repo="repos/$GITHUB_REPOSITORY"
ref="$repo/git/ref/tags/$tag"
release_id=$(gh api "$repo/releases/latest" --jq "select(.tag_name == \"$tag\" and .draft == false and .prerelease == false and .immutable != true) | .id")
[[ "$release_id" =~ ^[0-9]+$ ]]
release="$repo/releases/$release_id"
prefix="${RELEASE_COMMIT:0:12}"
pending="pending-$prefix-"
backup="previous-$prefix-"
work=$(mktemp -d)
switching=false

tag_commit() {
  gh api "$ref" --jq 'select(.object.type == "commit") | .object.sha'
}

load_assets() {
  assets=$(gh api "$release" --jq '.assets')
}

asset_field() {
  jq -r --arg name "$1" --arg field "$2" '.[] | select(.name == $name and .state == "uploaded") | .[$field]' <<<"$assets"
}

rename_asset() {
  gh api --method PATCH "$repo/releases/assets/$1" -f name="$2" --silent
}

rollback() {
  status=$?
  trap - EXIT
  set +e
  if ((status != 0)) && [[ "$switching" == true && "$(tag_commit)" == "$REPUBLISH_FROM" ]]; then
    load_assets
    for name in "${files[@]}"; do
      old=$(asset_field "$backup$name" id)
      if [[ -z "$old" ]]; then continue; fi
      live=$(asset_field "$name" id)
      if [[ -n "$live" ]]; then
        rename_asset "$live" "$pending$name" || continue
      fi
      rename_asset "$old" "$name"
    done
  fi
  rm -rf -- "$work"
  exit "$status"
}
trap rollback EXIT

tagged=$(tag_commit)
if [[ "$tagged" == "$REPUBLISH_FROM" ]]; then
  staged=()
  for name in "${files[@]}"; do
    cp --reflink=auto -- "$name" "$work/$pending$name"
    staged+=("$work/$pending$name")
  done
  gh release upload "$tag" "${staged[@]}" --clobber --repo "$GITHUB_REPOSITORY"
  load_assets
  for name in "${files[@]}"; do
    expected=$(sha256sum -- "$name")
    [[ "$(asset_field "$pending$name" digest)" == "sha256:${expected%% *}" ]]
    [[ -n "$(asset_field "$name" id)" || -n "$(asset_field "$backup$name" id)" ]]
  done

  switching=true
  for name in "${files[@]}"; do
    expected=$(sha256sum -- "$name")
    if [[ "$(asset_field "$name" digest)" == "sha256:${expected%% *}" ]]; then continue; fi
    live=$(asset_field "$name" id)
    old=$(asset_field "$backup$name" id)
    if [[ -n "$live" ]]; then
      if [[ -n "$old" ]]; then
        # A previous attempt switched this asset before the job was interrupted.
        gh api --method DELETE "$repo/releases/assets/$live" --silent
      else
        rename_asset "$live" "$backup$name"
      fi
    fi
    rename_asset "$(asset_field "$pending$name" id)" "$name"
  done
  load_assets
  for name in "${files[@]}"; do
    expected=$(sha256sum -- "$name")
    [[ "$(asset_field "$name" digest)" == "sha256:${expected%% *}" ]]
  done
  [[ "$(tag_commit)" == "$REPUBLISH_FROM" ]]
  gh api --method PATCH "$repo/git/refs/tags/$tag" -f sha="$RELEASE_COMMIT" -F force=true --silent
else
  [[ "$tagged" == "$RELEASE_COMMIT" ]]
fi

load_assets
for name in "${files[@]}"; do
  [[ -n "$(asset_field "$name" id)" ]]
done
printf 'Windows x64 便携版与安装程序\n\n启动文件为 `OCLR Stream.exe`。同版本重发请重新下载安装程序或便携包。\n\n源码提交：%s\n\n[打包、更新与安装验证](%s/%s/actions/runs/%s)\n' \
  "$RELEASE_COMMIT" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID" > "$work/release-notes.md"
gh release edit "$tag" --target "$RELEASE_COMMIT" --notes-file "$work/release-notes.md" --latest --repo "$GITHUB_REPOSITORY"
for name in "${files[@]}"; do
  for extra in "$pending$name" "$backup$name"; do
    id=$(asset_field "$extra" id)
    if [[ -n "$id" ]]; then
      gh api --method DELETE "$repo/releases/assets/$id" --silent
    fi
  done
done
