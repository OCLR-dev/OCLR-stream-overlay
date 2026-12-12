#!/usr/bin/env bash
set -euo pipefail

case "$GITHUB_REF_NAME" in
  main) tag=rolling-preview; package=OCLR-Windows-x64; title='OCLR 主版预览版' ;;
  test/custom-match) tag=rolling-custom-match; package=OCLR-Custom-Match-Windows-x64; title='OCLR Custom-Match' ;;
  *) echo 'Unsupported rolling branch' >&2; exit 1 ;;
esac

export GH_REPO="$GITHUB_REPOSITORY"
api="repos/$GH_REPO"
# A slower build or a rerun of an older commit must not roll the channel back.
if [[ "$(gh api "$api/commits/$GITHUB_REF_NAME" --jq .sha)" != "$GITHUB_SHA" ]]; then
  echo "Skipping superseded build $GITHUB_RUN_NUMBER"
  exit 0
fi
files=("$package"-v*.zip)
[[ ${#files[@]} == 1 && "${files[0]}" =~ ^$package-v([0-9]+\.[0-9]+\.[0-9]+)\.zip$ ]]
version=${BASH_REMATCH[1]}
[[ "$GITHUB_RUN_NUMBER" =~ ^[1-9][0-9]*$ ]]
jq -e '.passed == true' windows-native.json >/dev/null
sha256sum --check "${files[0]}.sha256"
zip="$package-v$version-build.$GITHUB_RUN_NUMBER.zip"
mv "${files[0]}" "$zip"
sha256sum "$zip" > "$zip.sha256"
title="$title · v$version · 构建 $GITHUB_RUN_NUMBER"
cat > notes.md <<EOF
Windows x64 滚动版 · [本次构建]($GITHUB_SERVER_URL/$GH_REPO/actions/runs/$GITHUB_RUN_ID) · [源码]($GITHUB_SERVER_URL/$GH_REPO/commit/$GITHUB_SHA)

已支持在线更新的滚动版请在下播后点「关于 → 检查更新」。启动器会自动下载并校验，确认后保存比赛并重启。

旧滚动版首次升级请将下方 ZIP 和同名 .zip.sha256 保存到同一目录，选择「关于 → 从本地 ZIP 更新」。首次使用请完整解压 ZIP。正式版与赛事定制版请继续使用各自的更新渠道。
EOF

if gh release view "$tag" --json isPrerelease,isDraft,assets > previous.json 2>lookup-error; then
  jq -e '.isPrerelease and (.isDraft | not)' previous.json >/dev/null
  # Never remove the current ZIP before its replacement has finished uploading.
  if jq -e --arg name "$zip" '.assets[] | select(.name == $name and .state == "uploaded")' previous.json >/dev/null; then
    echo "Build $GITHUB_RUN_NUMBER is already available"
  else
    gh release upload "$tag" "$zip.sha256" --clobber
    gh release upload "$tag" "$zip" --clobber
  fi
  gh api --method PATCH "$api/git/refs/tags/$tag" -f sha="$GITHUB_SHA" >/dev/null
  gh release edit "$tag" --title "$title" --notes-file notes.md --prerelease --latest=false
  while read -r asset; do
    if [[ "$asset" =~ ^$package-v[0-9]+\.[0-9]+\.[0-9]+-build\.([0-9]+)\.zip(\.sha256)?$ && ${BASH_REMATCH[1]} -lt $GITHUB_RUN_NUMBER ]]; then
      gh release delete-asset "$tag" "$asset" --yes
    fi
  done < <(jq -r '.assets[].name' previous.json)
elif grep -qx 'release not found' lookup-error; then
  gh release create "$tag" "$zip" "$zip.sha256" --target "$GITHUB_SHA" \
    --title "$title" --notes-file notes.md --prerelease --latest=false
else
  cat lookup-error >&2
  exit 1
fi
