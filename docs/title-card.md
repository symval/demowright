# Persistent title cards

Import `showTitleCard` and `hideTitleCard` from `demowright` to cover setup:

```ts
await showTitleCard(page, "Preparing demo", { subtitle: "Loading workspace" });
await page.goto("https://example.com/app");
await hideTitleCard(page);
```

The card is installed in each new document without waiting for images or other
load resources. It follows the page across origins. Hiding it also disables it
for subsequent navigations; calling show again updates or restores it.

On a responsive page, show waits for the initial overlay to be inserted. On a
blocked page, overlay updates return after one second and complete when the page
responds. The page-to-process state lookup is asynchronous, so this API does not
guarantee coverage of every recorded frame before or during navigation. Trim
setup footage when that guarantee is required.
