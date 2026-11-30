# 🎬 Movie Alert

Signed-in users save a movie and either **All Theatres** or a list of **preferred theatres**
in Chennai. A scheduled Catalyst job checks district.in and emails them when the movie starts
playing in a matching theatre, and again when new matching theatres are added.

This repository is the **web page**, hosted on Catalyst Slate (auto-deploys from `main`).
The backend (Catalyst functions) is kept in a separate private repository.

## Files

```
index.html            Main page
main.<version>.js     Page logic (sign-in check, theatre picker, save/load preference)
main.<version>.css    Styles
theatres.json         Theatre list shown in the picker (names as district.in writes them)
Auth/index.html       Catalyst sign-in page
```

## Releasing a change

Slate serves every file with a one-year browser cache that can't be changed. For each release,
rename `main.<version>.js` and `main.<version>.css` (e.g. to today's date) and update the two
lines in `index.html`, so visitors load the new code after a normal refresh.
`theatres.json` is always fetched fresh, so editing it needs no rename.

## How sign-in reaches the API

Before each API call the page gets a token from `catalyst.auth.generateAuthToken()` and sends
it as the `Authorization` header. The API identifies the user from that token only, never from
an email sent by the page.
