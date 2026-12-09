#!/usr/bin/env bash
# The Sprites the assistant's commands run in (src/agent/sandbox.ts): the deployment's, kept local ones such as
# mamilou-dev, and throwaway ones for local instances, one each, so that instances running side by side never share
# one. Conversation IDs start at 1 in every database, and two instances on one Sprite would open each other's /work/<id>.
#
#   scripts/sprite.sh list                    # the organisation's Sprites, and what each one is
#   scripts/sprite.sh bootstrap <name>        # creates it if missing and installs the programs its commands use
#   scripts/sprite.sh check <name>            # egress denied, a conversation shut in, the skills and libraries there
#   scripts/sprite.sh du <name>               # space per conversation
#   scripts/sprite.sh new [--bootstrap]       # a throwaway Sprite, mamilou-tmp-<random>; prints its name
#   scripts/sprite.sh rm <name>               # destroys a throwaway Sprite, files and all
#   scripts/sprite.sh prune [hours]           # destroys the throwaway ones created more than 12 hours ago, or <hours>
#
# Only throwaway Sprites are ever destroyed: a deployment's holds every
# conversation's working files, which no backup has. A new Sprite belongs to no database until an instance runs a
# command in it. Needs the `sprite` CLI logged in to the Sprites' organisation (`sprite login`; SPRITE_ORG picks
# another one).
#
# bootstrap installs Ubuntu packages under /usr, where every conversation's PATH looks, and the Python libraries Ubuntu
# does not package from PyPI, at pinned versions, into /opt/mamilou/python: a virtual environment that sees the
# Ubuntu ones too and comes first in every conversation's PATH, so its `python3` has both. A conversation can use what
# is installed from its next command. It is meant to be re-run: what is installed is left alone, and when nothing is
# missing the Sprite is not touched. On a new Sprite it takes about three minutes.
#
# The Sprite's egress is deny-all. An install allows the apt mirrors its sources name, and PyPI when a Python library is
# missing, for the length of the install only, and denies everything again on the way out, failure included.
# Conversations stay offline throughout: each runs in a network namespace with no route out (src/agent/sandbox.ts).
# The app also sets deny-all again at its next start.
set -Eeuo pipefail

# The programs, as Ubuntu packages. Add one here, re-run bootstrap, and say what it is for below. Installed
# without their recommends, so each one needed is named: the files people attach and the artifacts the assistant makes
# need PDF tools (text and page images, page surgery, OCR'd scans, images to PDF, HTML to PDF, forms and overlays),
# pandoc and the Python libraries for Word, Excel and data, charts, LibreOffice without its interface to render an
# Office file to PDF and recalculate a spreadsheet (and so check one it made) with its Python bridge to fill in a
# document's fields, the fonts Office documents expect, and HEIC conversion for iPhone photos. python3-venv makes the
# environment below, whose pinned Pillow, first in every conversation's PATH, is what the app runs to shrink every image
# `read` brings back, since the app decodes none itself (src/agent/workspace.ts); python3-pil is Ubuntu's, for the rest.
packages=(
	jq
	poppler-utils
	qpdf
	img2pdf
	ocrmypdf
	ghostscript
	weasyprint
	tesseract-ocr
	tesseract-ocr-eng
	tesseract-ocr-fra
	pandoc
	python3-docx
	python3-openpyxl
	python3-pandas
	python3-pypdf
	python3-reportlab
	python3-matplotlib
	python3-pil
	python3-venv
	libreoffice-writer-nogui
	libreoffice-calc-nogui
	libreoffice-impress-nogui
	python3-uno
	fonts-liberation2
	fonts-crosextra-carlito
	fonts-crosextra-caladea
	libheif-examples
)

# The Python libraries the skills use that Ubuntu does not package, pinned. python-pptx writes and edits PowerPoint
# decks, pdfplumber reads a PDF's words and tables with their positions. So are the dependencies of theirs that no
# Ubuntu package here satisfies, which pip would otherwise take at their latest, a different one on each Sprite:
# Pillow above all, since this environment comes first in every conversation's PATH, the app's image shrinking
# included (Ubuntu's is older than pdfplumber needs). Ubuntu's pdfminer.six is the one pdfplumber pins.
#
# Each is pinned to the one wheel Ubuntu 26.04's Python 3.14 installs on the Sprite's x86_64, by its sha256: pip
# installs nothing else, and builds nothing from source. A new Ubuntu Python fails the install on its hashes. To bump
# one, or after that, take its new version's wheel and hash from https://pypi.org/pypi/<name>/<version>/json, and the
# dependencies pip then installs beyond these (`pip install --dry-run --report -` in the Sprite's environment lists
# them); then re-run bootstrap.
python_dir=/opt/mamilou/python
python_packages=(
	"python-pptx==1.0.2 --hash=sha256:160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba"
	"pdfplumber==0.11.10 --hash=sha256:7741ea81bf165b474b153e6789d10d18e06b6ddcf3ec84289c3ef2fed6802580"
	"pillow==13.0.0 --hash=sha256:e91c2b1cbeae768c98752e67e717e283d68dae45717b41f2d91eaee648e37b7d"
	"pypdfium2==5.15.2 --hash=sha256:dc31aea5b0fb9fefc9b537a65f4113980b2c40798445736a7e6565bc85161e37"
	"xlsxwriter==3.3.1 --hash=sha256:8e2c89e59d733fe59e112317218c64fbbc276d90a8c144ebd6f7fa15e7ab184a"
)
pypi_hosts=(pypi.org files.pythonhosted.org)

sprite_cli=${SPRITE_CLI:-sprite}
# Expanded as ${org[@]+"${org[@]}"} below: bash before 4.4, the one macOS ships, calls an empty array unbound under
# set -u.
org=()
if [[ -n "${SPRITE_ORG:-}" ]]; then
	org+=(-o "${SPRITE_ORG}")
fi
throwaway_prefix=mamilou-tmp-
# JSON for the Sprites API, never expanded unquoted.
# shellcheck disable=SC2089
deny_all='{"rules":[{"domain":"*","action":"deny"}]}'
name=""

die() {
	echo "$*" >&2
	exit 1
}

usage() {
	{
		echo "usage:"
		sed -n 's/^#   \(scripts\/sprite\.sh\)/  \1/p' "${BASH_SOURCE[0]}"
	} >&2
	exit 2
}

# Destroys a throwaway Sprite, and refuses any other.
destroy() {
	[[ "$1" =~ ^${throwaway_prefix}[a-z0-9]+$ ]] || die "$1 is not a throwaway Sprite (${throwaway_prefix}…): leaving it alone"
	"${sprite_cli}" destroy ${org[@]+"${org[@]}"} --force "$1" >&2
}

# The organisation's Sprites as JSON, one object each.
sprites() {
	"${sprite_cli}" ${org[@]+"${org[@]}"} --json list "$@" |
		node -e 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => { for (const x of JSON.parse(s).sprites ?? []) console.log(JSON.stringify(x)); });'
}

exists() {
	sprites --prefix "$1" | NAME="$1" node -e '
		let s = "";
		process.stdin.on("data", (c) => (s += c)).on("end", () => {
			process.exit(s.split("\n").some((line) => line !== "" && JSON.parse(line).name === process.env.NAME) ? 0 : 1);
		});
	'
}

# A command in the Sprite, as its default user (`sprite`, with passwordless sudo).
in_sprite() {
	"${sprite_cli}" exec ${org[@]+"${org[@]}"} -s "${name}" --no-stdin -- "$@"
}

# Replace the Sprite's egress policy, as the app does through the SDK. The CLI's banner shows only on failure.
set_policy() {
	local output
	if ! output=$("${sprite_cli}" api ${org[@]+"${org[@]}"} -s "${name}" /policy/network -- -sS -f -X POST -H 'Content-Type: application/json' -d "$1" 2>&1); then
		echo "${output}" >&2
		return 1
	fi
}

create() {
	"${sprite_cli}" create ${org[@]+"${org[@]}"} --skip-console "$@" "${name}" >&2
}

bootstrap() {
	if ! exists "${name}"; then
		echo "${name}: creating it"
		create
	fi

	# dpkg-query lists only the packages it knows; a package never installed is missing from its output, not an error.
	local installed missing=() package frozen missing_python=() requirement hosts rules host
	installed=$(in_sprite dpkg-query -W -f='${db:Status-Status} ${Package}\n' "${packages[@]}" 2>/dev/null | awk '$1 == "installed" { print $2 }' || true)
	for package in "${packages[@]}"; do
		if ! grep -qxF -- "${package}" <<<"${installed}"; then
			missing+=("${package}")
		fi
	done

	# pip names each installed library as name==version, as python_packages pins it; no environment yet is an empty list.
	frozen=$(in_sprite "${python_dir}/bin/python3" -m pip list --format=freeze --disable-pip-version-check 2>/dev/null || true)
	for requirement in "${python_packages[@]}"; do
		if ! grep -qixF -- "${requirement%% *}" <<<"${frozen}"; then
			missing_python+=("${requirement%% *}")
		fi
	done

	if ((${#missing[@]} + ${#missing_python[@]} == 0)); then
		echo "${name}: nothing to install"
	else
		hosts=""
		if ((${#missing[@]} > 0)); then
			# The mirrors the Sprite's apt sources name.
			hosts=$(in_sprite sh -c "cat /etc/apt/sources.list.d/*.sources /etc/apt/sources.list 2>/dev/null" |
				grep -E '^(URIs:|deb[[:space:]])' | tr -s ' \t' '\n' | sed -nE 's#^https?://([^/]+).*#\1#p' | sort -u || true)
			[[ -n "${hosts}" ]] || die "no apt mirror found in ${name}'s sources"
		fi
		if ((${#missing_python[@]} > 0)); then
			hosts+=$'\n'$(printf '%s\n' "${pypi_hosts[@]}")
		fi
		rules=""
		for host in ${hosts}; do
			rules+="{\"domain\":\"${host}\",\"action\":\"allow\"},"
		done

		echo "${name}: installing ${missing[*]} ${missing_python[*]}; egress open to $(tr '\n' ' ' <<<"${hosts}")for the install"
		# Closed again right after the install, or on the way out of a failed one. On stderr: `new` prints only the name.
		# shellcheck disable=SC2090 # quoted where the trap runs
		trap 'set_policy "${deny_all}" && echo "${name}: egress denied again" >&2' EXIT
		set_policy "{\"rules\":[${rules}{\"domain\":\"*\",\"action\":\"deny\"}]}"
		# A new policy reloads within a moment; apt and pip retry what fails before it does.
		sleep 3
		if ((${#missing[@]} > 0)); then
			in_sprite sudo env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 update -q
			in_sprite sudo env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y -q --no-install-recommends "${missing[@]}"
		fi
		if ((${#missing_python[@]} > 0)); then
			# Ubuntu's own Python, by its path: the `sprite` user's PATH finds the Sprite's runtime first, which conversations
			# cannot see.
			in_sprite sudo /usr/bin/python3 -m venv --system-site-packages "${python_dir}"
			# Every pin, the installed ones too: in hash-checking mode pip takes hashes only from a requirements file, and
			# refuses any file, or any dependency, they do not name.
			in_sprite sudo sh -c 'printf "%s\n" "$@" >"$0"' "${python_dir}/requirements.txt" "${python_packages[@]}"
			in_sprite sudo "${python_dir}/bin/python3" -m pip install -q --no-cache-dir --retries 5 --require-hashes \
				--only-binary :all: --root-user-action=ignore --disable-pip-version-check -r "${python_dir}/requirements.txt"
		fi
		set_policy "${deny_all}"
		trap - EXIT
		echo "${name}: egress denied again"
	fi

	echo "${name}: versions"
	in_sprite dpkg-query -W -f='  ${Package} ${Version}\n' "${packages[@]}"
	in_sprite "${python_dir}/bin/python3" -m pip list --format=freeze --disable-pip-version-check |
		grep -iE "^($(printf '%s|' "${python_packages[@]%%==*}" | sed 's/|$//'))==" | sed 's/^/  /'
}

# What a conversation should find, tried as conversation 0, which never exists: its own user, no /.sprite (whose
# socket manages the whole Sprite), no other conversation's directory, no secret, and the skills and libraries.
probe='
ok() { echo "ok    $*"; }
fail() { echo "FAIL  $*"; }
user=$(id -un)
[ "${user}" = c0 ] && ok "conversation 0 runs as c0" || fail "conversation 0 runs as ${user}"
[ -z "$(ls -A /.sprite 2>/dev/null)" ] && ok "/.sprite is hidden" || fail "/.sprite is visible"
ls /work >/dev/null 2>&1 && fail "/work lists the other conversations" || ok "the other conversations are out of reach"
# The launcher mounts its own /tmp, /var/tmp and /run/lock, whose mount points find still names.
shared=$(find / -xdev -type d -perm -0002 ! -path /tmp ! -path /var/tmp ! -path /run/lock 2>/dev/null | tr "\n" " ")
[ -z "${shared}" ] && ok "no folder is shared with the other conversations" ||
	fail "folders every conversation writes in: ${shared}(the launcher in src/agent/sandbox.ts covers those the setup lists)"
secrets=$(env | cut -d= -f1 | grep -E "TOKEN|KEY|SECRET|PASSWORD" | tr "\n" " ")
[ -z "${secrets}" ] && ok "no secret in its environment" || fail "secret-looking variables: ${secrets}"
if [ -r /opt/mamilou/skills/.version ]; then
	ok "skills $(cat /opt/mamilou/skills/.version): $(ls /opt/mamilou/skills | tr "\n" " ")"
else
	fail "no skills yet: the app copies them with its first command since its start"
fi
python3 -c "import pptx, pdfplumber, uno" 2>/dev/null && ok "python-pptx, pdfplumber and uno import" ||
	fail "the Python libraries are missing: scripts/sprite.sh bootstrap"
'

check() {
	local output
	if output=$(in_sprite curl -sS -m 5 https://example.com 2>&1); then
		output="FAIL  egress is open: example.com answered"
	else
		output="ok    egress is denied ($(tail -n 1 <<<"${output}"))"
	fi
	if in_sprite test -x /opt/mamilou/bin/enter; then
		# A launcher that fails is a finding like the others, not the end of the report.
		output+=$'\n'$(in_sprite sudo /opt/mamilou/bin/enter 0 /bin/sh -c "${probe}" 2>&1 ||
			echo "FAIL  the launcher failed as conversation 0")
	else
		output+=$'\n'"FAIL  no launcher yet: the app installs it with its first command since its start"
	fi
	echo "${name}:"
	# Every line, not only the first: an expansion would indent only one.
	# shellcheck disable=SC2001
	sed 's/^/  /' <<<"${output}"
	! grep -q '^FAIL' <<<"${output}"
}

list() {
	sprites | PREFIX="${throwaway_prefix}" node -e '
		let s = "";
		process.stdin.on("data", (c) => (s += c)).on("end", () => {
			for (const line of s.split("\n").filter(Boolean)) {
				const sprite = JSON.parse(line);
				const role =
					sprite.name.startsWith(process.env.PREFIX) ? "throwaway" : "kept";
				const created = String(sprite.created_at ?? "").slice(0, 16).replace("T", " ");
				console.log(`${sprite.name.padEnd(28)} ${role.padEnd(10)} ${String(sprite.status ?? "").padEnd(8)} created ${created}`);
			}
		});
	'
}

command -v "${sprite_cli}" >/dev/null || die "the sprite CLI is not installed: see https://docs.fly.io/sprites/cli/installation.md"

case "${1:-}" in
	list)
		[[ $# -eq 1 ]] || usage
		list
		;;
	bootstrap | check | du)
		[[ $# -eq 2 ]] || usage
		name=$2
		case "$1" in
			bootstrap) bootstrap ;;
			check) check ;;
			du) in_sprite sudo sh -c 'du -sh /work/* 2>/dev/null || echo "no conversation has run a command yet"' ;;
		esac
		;;
	new)
		[[ $# -eq 1 || ($# -eq 2 && "$2" == "--bootstrap") ]] || usage
		# Six random bytes in hex: od reads exactly that much, where `tr </dev/urandom | head` would die of SIGPIPE.
		name=${throwaway_prefix}$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
		create --label mamilou-tmp
		if [[ $# -eq 2 ]]; then
			# A bootstrap that fails or is interrupted destroys the Sprite: its caller never gets the name, so nothing else
			# would. In a process of its own, whose EXIT trap, closing the egress, cannot replace this one.
			trap '"${sprite_cli}" destroy ${org[@]+"${org[@]}"} --force "${name}" >&2 || true' EXIT
			trap 'exit 143' TERM INT HUP
			"${BASH_SOURCE[0]}" bootstrap "${name}" >&2
			trap - EXIT TERM INT HUP
		fi
		echo "${name}"
		;;
	rm)
		[[ $# -eq 2 ]] || usage
		destroy "$2"
		;;
	prune)
		[[ $# -le 2 && "${2:-12}" =~ ^[0-9]+$ ]] || usage
		for old in $(sprites --prefix "${throwaway_prefix}" | HOURS="${2:-12}" node -e '
			let s = "";
			process.stdin.on("data", (c) => (s += c)).on("end", () => {
				const before = Date.now() - Number(process.env.HOURS) * 3_600_000;
				for (const line of s.split("\n").filter(Boolean)) {
					const sprite = JSON.parse(line);
					if (Date.parse(sprite.created_at) < before) console.log(sprite.name);
				}
			});
		'); do
			destroy "${old}"
			echo "removed ${old}"
		done
		;;
	*) usage ;;
esac
