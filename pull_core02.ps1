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
# 使い方: .\pull_core02.ps1 [-Repo リポジトリのフォルダ]（省略するとこのファイルの所）

param([string]$Repo = $PSScriptRoot)

$Branch = "experimental/core-v02"

function Invoke-Git {
    & git -C $Repo @args
    if ($LASTEXITCODE -ne 0) {
        Write-Host "git $($args -join ' ') が失敗しました（終了コード $LASTEXITCODE）。" -ForegroundColor Red
        exit 1
    }
}

Write-Host "GitHub から $Branch を取ってきます…" -ForegroundColor Cyan
Invoke-Git fetch origin "+refs/heads/${Branch}:refs/remotes/origin/${Branch}"

$current = & git -C $Repo symbolic-ref --short -q HEAD
if ($current -ne $Branch) {
    $dirty = & git -C $Repo status --porcelain --untracked-files=no
    if ($dirty) {
        $here = if ($current) { $current } else { "HEAD" }
        Write-Host "コミットしていない変更があるので、切り替えずに止めます（$here のまま）。" -ForegroundColor Red
        & git -C $Repo status --short --untracked-files=no
        exit 1
    }
    & git -C $Repo show-ref --verify --quiet "refs/heads/$Branch"
    if ($LASTEXITCODE -eq 0) {
        Invoke-Git switch $Branch
    }
    else {
        Invoke-Git switch -c $Branch "origin/$Branch"
    }
    # 後のふつうの git pull が同じブランチを取り込むように、追う先を書く。
    Invoke-Git config "branch.$Branch.remote" origin
    Invoke-Git config "branch.$Branch.merge" "refs/heads/$Branch"
}

& git -C $Repo merge --ff-only "origin/$Branch"
if ($LASTEXITCODE -ne 0) {
    Write-Host "手元の $Branch に GitHub に無いコミットがあるので、早送りできません。混ぜずに止めます。" -ForegroundColor Red
    & git -C $Repo log --oneline "origin/$Branch..$Branch"
    exit 1
}

Write-Host "取り込みました:" -ForegroundColor Green
& git -C $Repo log -1 '--format=  %h %ad %s' '--date=format:%Y-%m-%d %H:%M'
