# OpenClient on Arch Linux

`PKGBUILD` is the recipe that Arch Linux uses to build OpenClient as a package, called `openclient-git`.
It always builds the newest code from `main`.
`.SRCINFO` is a summary of it that the AUR website reads. Don't edit that one by hand.

## Install it from here

    sudo pacman -S --needed base-devel git
    git clone --depth 1 https://github.com/karst/OpenClient
    cd OpenClient/packaging/aur
    makepkg -si

To update, run `makepkg -si` there again. To remove it: `sudo pacman -R openclient-git`.

## Put it on the AUR

The AUR isn't accepting new accounts at the moment (December 2026). Once you have one, with your SSH key added to it:

1. Check on https://aur.archlinux.org that nobody else has `openclient-git` yet.
2. Fetch the empty package: `git clone ssh://aur@aur.archlinux.org/openclient-git.git`
3. Copy `PKGBUILD` and `.SRCINFO` into it. The AUR only accepts the `master` branch.
4. Then: `git add PKGBUILD .SRCINFO`, `git commit -m "First version"` and `git push origin HEAD:master`

New OpenClient versions don't need anything here. Only when the recipe itself changes (such as a new
system library): raise `pkgrel`, run `makepkg --printsrcinfo > .SRCINFO`, and push both files again.
