---
title: "React Compiler in practice: automatic memoization, the Rules of React, and a safe rollout"
dek: "React Compiler 1.0 memoizes components and hooks at build time, so most hand-written useMemo, useCallback and React.memo becomes unnecessary. It only works if your code follows the Rules of React. This guide explains what the compiler does, what breaks it, and how to roll it out to an existing app without surprises."
date: 2026-02-16
topic: engineering
tags: [react, javascript, performance, frontend, tooling]
takeaways:
  - "The compiler is a build-time transform that memoizes components and hooks automatically; Meta reported up to 12% faster loads and navigations and some interactions over 2.5x faster in the Quest Store."
  - "It relies on the Rules of React: pure, idempotent renders, no mutation of props, state or values passed to JSX, and hooks called at the top level. Fix lint violations first."
  - "Adopt gradually (by directory, by opt-in directive, or behind a runtime flag), keep existing useMemo/useCallback until tested, and use 'use no memo' to exclude a problem component."
sources:
  - title: "React Compiler v1.0"
    publisher: React blog
    url: https://react.dev/blog/2025/10/07/react-compiler-1
  - title: "Incremental Adoption"
    publisher: React documentation
    url: https://react.dev/learn/react-compiler/incremental-adoption
  - title: "Rules of React"
    publisher: React documentation
    url: https://react.dev/reference/rules
further:
  - title: "Introduction to React Compiler"
    publisher: React documentation
    url: https://react.dev/learn/react-compiler/introduction
---

Every React developer has written this code: a component re-renders too often, so you wrap a value in `useMemo`, a handler in `useCallback` and a child in `React.memo`, then spend the next week maintaining dependency arrays. **React Compiler** replaces that manual work. The React team describes it as "a build-time tool that optimizes your React app through automatic memoization", and version 1.0, released in October 2025, is declared production-ready after being "battle tested on major apps at Meta".

## What it does

The compiler runs as a Babel plugin (with integrations for Vite, Next.js, Expo and others). It analyses each component and hook, works out which values depend on which inputs, and rewrites the function so that:

- derived values are recomputed only when their inputs change,
- JSX subtrees are reused when their inputs haven't changed,
- callbacks keep a stable identity unless what they capture changes.

It does this automatically for every compiled component, without dependency arrays to maintain. It optimizes **components and hooks**, not arbitrary functions, although an expensive call made *inside* a component is cached as part of it.

Meta's numbers from the Quest Store: initial loads and cross-page navigations improved "by up to 12%", certain interactions were "more than 2.5× faster", and memory use was neutral. As the post says, your mileage may vary.

The compiler works with React 17 and up. On 17 and 18 you set a `target` in its config and add the `react-compiler-runtime` package.

## The deal: follow the Rules of React

Automatic memoization is only safe if your components behave the way React assumes. The compiler relies on the **Rules of React**:

1. **Components and hooks are pure.** Same props, state and context give the same output, and side effects happen outside render (in effects and event handlers).
2. **Props and state are immutable.** Never mutate them. Create new objects.
3. **Values passed to hooks and JSX are immutable afterwards.** Don't mutate an object after handing it to a hook or putting it in JSX.
4. **React calls your components and hooks.** Never call a component as a function, and never pass hooks around as values.
5. **Hooks run at the top level**, never inside conditions or loops, and only from React functions.

Code that breaks these rules often "works" today by accident, for example by mutating an array and relying on a re-render triggered by something else. Under the compiler, that mutation might not be noticed, because the memoized value is reused.

```jsx
// Breaks the rules: mutates a value that was already passed to JSX
function List({ items }) {
  const sorted = items;          // same array as the prop
  const view = <Rows data={sorted} />;
  sorted.sort(byDate);           // mutation after use, and of a prop
  return view;
}

// Follows them: derive a new value
function List({ items }) {
  const sorted = items.toSorted(byDate);
  return <Rows data={sorted} />;
}
```

## Step 1: turn on the lint rules

Compiler-powered lint rules now ship in `eslint-plugin-react-hooks`'s `recommended` presets, and they work *without* the compiler installed. Start there:

```js
// eslint.config.js
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig } from "eslint/config";

export default defineConfig([reactHooks.configs.flat.recommended]);
```

Rules such as `set-state-in-render`, `set-state-in-effect` and `refs` point at exactly the patterns that confuse the compiler. Fixing them is worthwhile even if you never enable it, because they're real bugs or performance traps.

## Step 2: adopt incrementally

The React docs describe several approaches. Use whichever matches your risk tolerance:

- **By directory.** Apply the Babel plugin only to some paths with Babel's `overrides` (for example `src/modern/**`), and expand as you go.
- **By opt-in.** Set `compilationMode: "annotation"` and add a `"use memo"` directive to the components you want compiled.
- **Behind a runtime flag.** The `gating` option wraps compiled code in a check against your feature-flag function, so the optimized version runs only for users in the rollout. That lets you A/B test the compiler in production and turn it off without a deploy.
- **Opt-out where needed.** A `"use no memo"` directive inside a component excludes it while you investigate a problem.

## Step 3: what to do with existing memoization

The React team's guidance is careful:

- **New code:** rely on the compiler, and use `useMemo` / `useCallback` only where you need precise control.
- **Existing code:** leave current memoization in place, or remove it only with testing, because removing it can change what the compiler produces.

One case where explicit memoization still matters is **effect dependencies**. If an effect depends on an object or function, you want its identity to change only when you intend the effect to re-run. Keep explicit control there and make the intent obvious.

## Verifying the rollout

- **Measure, don't assume.** Use the React DevTools profiler and your real-user metrics (INP, navigation timing) before and after, on the screens users care about.
- **Watch for behaviour changes**, not just speed. A component that silently depended on mutation or impure render shows up as stale UI after compilation. The lint rules catch most cases, and tests and gated rollout catch the rest.
- **Check bundle size.** Compiled output adds memoization code. It's usually small, but verify it on large apps.

## In short

React Compiler turns manual memoization into a build step: components and hooks are memoized automatically and more precisely than most people do by hand. The price is following the Rules of React, which the new lint rules enforce. Fix lint violations first, roll out by directory, opt-in directive or runtime flag, keep existing `useMemo` and `useCallback` until tested, and measure the result on your real screens.
