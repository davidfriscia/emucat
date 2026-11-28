#!/bin/bash
# Synthetic disk images for Disk Image Explorer's tests (decision 0062), and their references.
#
# Run by `apps/api/scripts/generate-disk-fixtures.mjs` in a Debian container with qemu-utils, dosfstools, mtools,
# fdisk, gdisk, genisoimage, ntfs-3g and libguestfs. Every image is made by those tools, and every expected value in
# `reference.txt` is read back by them (mtools, isoinfo, guestfish, qemu-img), never by EmuCat's own code, so that
# the tests compare EmuCat with independent implementations.
#
# Contents are deterministic (fixed text, fixed dates through SOURCE_DATE_EPOCH and touch -d), and the images are
# compressed with `gzip -n`, so a run on another machine gives the same references; the images themselves can differ
# in volume serial numbers and timestamps written by the tools, which the tests never compare.
set -euo pipefail
export LC_ALL=C.UTF-8 TZ=UTC SOURCE_DATE_EPOCH=946684800
out=/out
work=$(mktemp -d)
cd "$work"
ref="$out/reference.txt"
: > "$ref"
note() { printf '%s\n' "$*" >> "$ref"; }

# --- content ---------------------------------------------------------------------------------------------------------
content() {
  local dir=$1
  mkdir -p "$dir/DOCS/DEEP/LEVEL2/LEVEL3" "$dir/Program Files"
  printf 'EmuCat disk fixture.\r\nThis file is plain text.\r\n' > "$dir/README.TXT"
  printf '# Notes\n\nA *Markdown* file inside a directory.\n' > "$dir/DOCS/NOTES.MD"
  printf 'deep\n' > "$dir/DOCS/DEEP/LEVEL2/LEVEL3/FILE.TXT"
  printf 'A file whose name is long and has spaces.\n' > "$dir/A long file name.txt"
  printf 'Tutto bene: caffè, perché, città.\n' > "$dir/Program Files/Caffè.txt"
  seq -f '%08g' 1 40000 > "$dir/BIG.TXT"            # 360,000 bytes: several clusters, several reads
  : > "$dir/EMPTY.DAT"
  # A 1x1 PNG.
  printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' \
    | base64 -d > "$dir/PIXEL.PNG"
  find "$dir" -exec touch -d '2001-02-03 04:05:06' {} +
}
content src

hashes() { # <dir>: "path sha256" of every file, sorted, relative
  (cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sed 's|  \./| |')
}
note "== source files (sha256 path)"
hashes src | awk '{print $1, substr($0, 66)}' >> "$ref"

# --- FAT -------------------------------------------------------------------------------------------------------------
# mtools copies a tree into an image at an offset; FAT keeps 8.3 short names beside long ones.
fat_fill() { # <image> <offset>
  local spec="$1@@$2"
  MTOOLS_NO_VFAT=0 mcopy -s -p -m -i "$spec" src/* ::/
  # A fragmented file: FRAG.BIN fills the gap left by GAP.BIN, then continues after KEEP.BIN.
  head -c 6000 /dev/zero | tr '\0' 'g' > gap.bin
  head -c 6000 /dev/zero | tr '\0' 'k' > keep.bin
  seq -f 'fragment %06g' 1 2000 > frag.bin
  mcopy -i "$spec" gap.bin ::/GAP.BIN
  mcopy -i "$spec" keep.bin ::/KEEP.BIN
  mdel -i "$spec" ::/GAP.BIN
  mcopy -i "$spec" frag.bin ::/FRAG.BIN
}
fat_reference() { # <name> <image> <offset>
  local spec="$2@@$3"
  note "== $1 mdir"
  mdir -/ -b -i "$spec" ::/ | sort >> "$ref"
  note "== $1 sha256"
  for path in /README.TXT '/A long file name.txt' '/Program Files/Caffè.txt' /BIG.TXT /DOCS/NOTES.MD \
    /DOCS/DEEP/LEVEL2/LEVEL3/FILE.TXT /FRAG.BIN /PIXEL.PNG /EMPTY.DAT; do
    printf '%s %s\n' "$(mtype -i "$spec" "::$path" | sha256sum | cut -c1-64)" "$path" >> "$ref"
  done
}

# 1. A 1.44 MB FAT12 floppy, no partition table.
truncate -s 1474560 floppy.img
mformat -i floppy.img -f 1440 -v EMUCATFLOP -N 12345678 ::
fat_fill floppy.img 0
fat_reference floppy floppy.img 0

# 2. A 40 MiB disk, MBR, one FAT16 partition from sector 2048.
truncate -s 40M fat16-mbr.img
printf 'label: dos\nlabel-id: 0x0e1ca700\nstart=2048, type=6, bootable\n' | sfdisk -q fat16-mbr.img
sectors=$(( (40 * 1024 * 1024 / 512) - 2048 ))
mkfs.fat -F 16 -n EMUCAT16 -i 0E1CA716 --offset 2048 fat16-mbr.img $(( sectors / 2 )) > /dev/null
fat_fill fat16-mbr.img 1048576
fat_reference fat16-mbr fat16-mbr.img 1048576

# 3. An 80 MiB disk, GPT, one FAT32 partition.
truncate -s 80M fat32-gpt.img
sgdisk -o -n 1:2048:+70M -t 1:0700 -c '1:EmuCat data' fat32-gpt.img > /dev/null
sgdisk -U 11111111-2222-3333-4444-555555555555 -u 1:66666666-7777-8888-9999-000000000000 fat32-gpt.img > /dev/null
mkfs.fat -F 32 -n EMUCAT32 -i 0E1CA732 --offset 2048 fat32-gpt.img $(( 70 * 1024 )) > /dev/null
fat_fill fat32-gpt.img 1048576
fat_reference fat32-gpt fat32-gpt.img 1048576
note "== fat32-gpt sgdisk"
sgdisk -p fat32-gpt.img | grep -E '^ +[0-9]' >> "$ref"

# 4. A 64 MiB disk, MBR with a primary partition and two logical ones in an extended partition.
truncate -s 64M ebr.img
printf 'label: dos\nlabel-id: 0x0e1ca7eb\nstart=2048, size=20480, type=6\nstart=22528, type=5\nstart=24576, size=16384, type=6\nstart=43008, size=20480, type=e\n' \
  | sfdisk -q ebr.img
note "== ebr sfdisk"
sfdisk -d ebr.img | grep '^ebr.img' >> "$ref"
mkfs.fat -F 16 -n PRIMARY --offset 2048 ebr.img 10240 > /dev/null
mkfs.fat -F 12 -n LOGICAL1 --offset 24576 ebr.img 8192 > /dev/null
mkfs.fat -F 16 -n LOGICAL2 --offset 43008 ebr.img 10240 > /dev/null
printf 'in the first logical partition\n' > l1.txt
printf 'in the second logical partition\n' > l2.txt
mcopy -i ebr.img@@$((24576 * 512)) l1.txt ::/L1.TXT
mcopy -i ebr.img@@$((43008 * 512)) l2.txt ::/L2.TXT
note "== ebr sha256"
printf '%s p5 /L1.TXT\n' "$(mtype -i ebr.img@@$((24576 * 512)) ::/L1.TXT | sha256sum | cut -c1-64)" >> "$ref"
printf '%s p6 /L2.TXT\n' "$(mtype -i ebr.img@@$((43008 * 512)) ::/L2.TXT | sha256sum | cut -c1-64)" >> "$ref"

# --- ISO 9660 --------------------------------------------------------------------------------------------------------
mkdir -p isosrc
cp -a src/. isosrc/
ln -s README.TXT isosrc/LINK.TXT
genisoimage -quiet -R -J -V EMUCAT_CD -o cd-rr-joliet.iso isosrc
genisoimage -quiet -J -V EMUCAT_J -o cd-joliet.iso src
genisoimage -quiet -V EMUCAT_ISO -o cd-plain.iso src
for iso in cd-rr-joliet cd-joliet cd-plain; do
  note "== $iso isoinfo"
  case $iso in
    cd-rr-joliet) flags='-R' ;;
    cd-joliet) flags='-J' ;;
    *) flags='' ;;
  esac
  isoinfo $flags -f -i $iso.iso | sort >> "$ref"
done
note "== cd-rr-joliet sha256"
for path in /README.TXT '/A long file name.txt' '/Program Files/Caffè.txt' /BIG.TXT /DOCS/DEEP/LEVEL2/LEVEL3/FILE.TXT; do
  printf '%s %s\n' "$(isoinfo -R -i cd-rr-joliet.iso -x "$path" | sha256sum | cut -c1-64)" "$path" >> "$ref"
done

# --- NTFS ------------------------------------------------------------------------------------------------------------
# libguestfs formats and fills the volume inside its own appliance (ntfs-3g), then reads it back.
truncate -s 48M ntfs-mbr.img
export LIBGUESTFS_BACKEND=direct
guestfish --rw -a ntfs-mbr.img <<'EOF'
run
part-init /dev/sda mbr
part-add /dev/sda p 2048 -1
part-set-mbr-id /dev/sda 1 0x07
mkfs ntfs /dev/sda1 label:EMUCATNTFS
mount /dev/sda1 /
copy-in src/README.TXT src/BIG.TXT src/EMPTY.DAT src/PIXEL.PNG src/DOCS /
mkdir "/Program Files"
copy-in "src/Program Files/Caffè.txt" "/Program Files"
copy-in "src/A long file name.txt" /
ln /README.TXT /HARDLINK.TXT
ln-s README.TXT /SYMLINK.TXT
umount /
EOF
note "== ntfs-mbr find"
guestfish --ro -a ntfs-mbr.img -m /dev/sda1 find / | sort >> "$ref"
note "== ntfs-mbr sha256"
for path in /README.TXT '/A long file name.txt' '/Program Files/Caffè.txt' /BIG.TXT /DOCS/DEEP/LEVEL2/LEVEL3/FILE.TXT /HARDLINK.TXT; do
  printf '%s %s\n' "$(guestfish --ro -a ntfs-mbr.img -m /dev/sda1 checksum sha256 "$path")" "$path" >> "$ref"
done

# --- virtual disk formats --------------------------------------------------------------------------------------------
# The same FAT16 disk in each format; qemu-img compare proves each is the raw disk, sector for sector.
qemu-img convert -f raw -O vpc -o subformat=dynamic fat16-mbr.img fat16-dynamic.vhd
qemu-img convert -f raw -O vpc -o subformat=fixed,force_size=on fat16-mbr.img fat16-fixed.vhd
qemu-img convert -f raw -O qcow2 -o compat=0.10 fat16-mbr.img fat16-v2.qcow2
qemu-img convert -f raw -O qcow2 -o compat=1.1,cluster_size=4096 fat16-mbr.img fat16-v3-4k.qcow2
qemu-img convert -f raw -O qcow2 -c -o compat=1.1 fat16-mbr.img fat16-compressed.qcow2
qemu-img convert -f raw -O vdi fat16-mbr.img fat16-dynamic.vdi
qemu-img convert -f raw -O vdi -o static=on fat16-mbr.img fat16-fixed.vdi
qemu-img convert -f raw -O qcow2 ntfs-mbr.img ntfs.qcow2
note "== qemu-img compare"
for image in fat16-dynamic.vhd fat16-fixed.vhd fat16-v2.qcow2 fat16-v3-4k.qcow2 fat16-compressed.qcow2 \
  fat16-dynamic.vdi fat16-fixed.vdi; do
  case $image in *.vhd) format=vpc ;; *.vdi) format=vdi ;; *) format=qcow2 ;; esac
  printf '%s %s\n' "$image" "$(qemu-img compare -q -f raw -F $format fat16-mbr.img "$image" && echo identical)" >> "$ref"
done
printf '%s %s\n' ntfs.qcow2 "$(qemu-img compare -q -f raw -F qcow2 ntfs-mbr.img ntfs.qcow2 && echo identical)" >> "$ref"

# Formats that must be refused.
qemu-img create -q -f qcow2 -b fat16-v2.qcow2 -F qcow2 backing.qcow2
qemu-img create -q -f vhdx unsupported.vhdx 16M
qemu-img create -q -f vmdk unsupported.vmdk 16M
qemu-img create -q -f vpc -o subformat=dynamic empty.vhd 16M

for file in floppy.img fat16-mbr.img fat32-gpt.img ebr.img cd-rr-joliet.iso cd-joliet.iso cd-plain.iso ntfs-mbr.img \
  fat16-dynamic.vhd fat16-fixed.vhd fat16-v2.qcow2 fat16-v3-4k.qcow2 fat16-compressed.qcow2 fat16-dynamic.vdi \
  fat16-fixed.vdi ntfs.qcow2 backing.qcow2 unsupported.vhdx unsupported.vmdk empty.vhd; do
  gzip -n -9 -c "$file" > "$out/$file.gz"
done
note "== image sha256 (uncompressed)"
sha256sum floppy.img fat16-mbr.img fat32-gpt.img ebr.img cd-rr-joliet.iso cd-joliet.iso cd-plain.iso ntfs-mbr.img \
  fat16-dynamic.vhd fat16-fixed.vhd fat16-v2.qcow2 fat16-v3-4k.qcow2 fat16-compressed.qcow2 fat16-dynamic.vdi \
  fat16-fixed.vdi ntfs.qcow2 >> "$ref"
note "== tools"
{ qemu-img --version | head -1; mtools --version | head -1; mkfs.fat --help 2>&1 | head -1; sfdisk --version; \
  sgdisk --version | head -1; genisoimage --version; guestfish --version; } >> "$ref" 2>&1
