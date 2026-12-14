#!/bin/bash
# core0.2（experimental/core0.2）の入ったブランチ experimental/core-v02 を取り込む。
#
# このフォルダを experimental/core-v02 に切り替えて、GitHub の同じ名前の
# ブランチを早送り（fast-forward）でだけ取り込む。切り替えた後は、ふつうの
# `git pull` もこのブランチを取り込む。main に戻すときは `git switch main`。
#
# 止まる所（何も書き換えずに止まる）
# - 切り替える時に、コミットしていない変更がある
# - 手元のこのブランチに、GitHub に無いコミットがある（早送りにならない）
#
# 使い方: ./pull_core02.sh [リポジトリのフォルダ]（省略するとこのファイルの所）

set -euo pipefail

main() {
	local branch="experimental/core-v02"
	local repo="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
	local g=(git -C "$repo")

	echo "GitHub から $branch を取ってきます…"
	"${g[@]}" fetch origin "+refs/heads/$branch:refs/remotes/origin/$branch"

	local current
	current="$("${g[@]}" symbolic-ref --short -q HEAD || true)"
	if [ "$current" != "$branch" ]; then
		if [ -n "$("${g[@]}" status --porcelain --untracked-files=no)" ]; then
			echo "コミットしていない変更があるので、切り替えずに止めます（${current:-HEAD} のまま）。" >&2
			"${g[@]}" status --short --untracked-files=no >&2
			return 1
		fi
		if "${g[@]}" show-ref --verify --quiet "refs/heads/$branch"; then
			"${g[@]}" switch "$branch"
		else
			"${g[@]}" switch -c "$branch" "origin/$branch"
		fi
		# 後のふつうの git pull が同じブランチを取り込むように、追う先を書く。
		"${g[@]}" config "branch.$branch.remote" origin
		"${g[@]}" config "branch.$branch.merge" "refs/heads/$branch"
	fi

	if ! "${g[@]}" merge --ff-only "origin/$branch"; then
		echo "手元の $branch に GitHub に無いコミットがあるので、早送りできません。混ぜずに止めます。" >&2
		"${g[@]}" log --oneline "origin/$branch..$branch" >&2
		return 1
	fi

	echo "取り込みました:"
	"${g[@]}" log -1 --format='  %h %ad %s' --date=format:'%Y-%m-%d %H:%M'
}

main "$@"
exit
