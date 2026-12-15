#!/usr/bin/env node
/**
 * Dependency-free sanity checks for this static site.
 * Run with: node scripts/validate-site.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const checked = { javascript: 0, json: 0, localReferences: 0, projects: 0, projectImages: 0 };

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".github") return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const files = walk(root);
const relative = (file) => path.relative(root, file).split(path.sep).join("/");

/* Keep the main responsive layout boundary aligned between CSS and JavaScript. */
const headerCss = fs.readFileSync(path.join(root, "header.css"), "utf8");
const homepageScript = fs.readFileSync(path.join(root, "script.js"), "utf8");
if (!/@media\s*\(orientation:\s*landscape\)/.test(headerCss)) {
  errors.push("The shared header must switch layout with (orientation: landscape).");
}
if (/max-width:\s*(?:800|810)px|min-width:\s*(?:801|811)px/.test(homepageScript)) {
  errors.push("script.js must not use the old pixel layout boundary; use orientation.");
}

for (const stylesheet of ["style.css", "undersidor.css", "header.css"]) {
  const css = fs.readFileSync(path.join(root, stylesheet), "utf8");
  // Lightweight delimiter check that catches accidental unmatched CSS braces
  // without introducing a parser dependency into this static site.
  let depth = 0;
  let quote = null;
  let inComment = false;
  let escaped = false;
  for (let index = 0; index < css.length; index++) {
    const character = css[index];
    const next = css[index + 1];
    if (inComment) {
      if (character === "*" && next === "/") {
        inComment = false;
        index++;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === "/" && next === "*") {
      inComment = true;
      index++;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "{") {
      depth++;
    } else if (character === "}") {
      depth--;
      if (depth < 0) break;
    }
  }
  if (depth !== 0 || inComment || quote) {
    errors.push(`${stylesheet} has unbalanced CSS delimiters.`);
  }
}

for (const file of files.filter((item) => item.endsWith(".js"))) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  checked.javascript++;
  if (result.status !== 0) errors.push(`JavaScript syntax error in ${relative(file)}:\n${result.stderr || result.stdout}`);
}

for (const file of files.filter((item) => item.endsWith(".json"))) {
  checked.json++;
  try {
    JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    errors.push(`Invalid JSON in ${relative(file)}: ${error.message}`);
  }
}

function checkReference(sourceFile, rawValue, kind) {
  const value = rawValue.trim().replaceAll("&amp;", "&");
  if (!value || value.startsWith("#") || /^(?:[a-z]+:|\/\/)/i.test(value)) return;
  const clean = value.split("#", 1)[0].split("?", 1)[0];
  if (!clean) return;
  let resolved;
  if (clean.startsWith("/")) {
    resolved = path.join(root, clean.replace(/^\/+/, ""));
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) resolved = path.join(resolved, "index.html");
  } else {
    resolved = path.resolve(path.dirname(sourceFile), decodeURIComponent(clean));
  }
  checked.localReferences++;
  if (!fs.existsSync(resolved)) {
    errors.push(`Missing local ${kind} reference in ${relative(sourceFile)}: "${rawValue}"`);
  }
}

// Validate the project catalogue's shape and identifiers before the UI consumes it.
const projectsFile = path.join(root, "data", "projects.json");
if (fs.existsSync(projectsFile)) {
  try {
    const projects = JSON.parse(fs.readFileSync(projectsFile, "utf8"));
    const allowedServices = new Set([
      "byggnadsplatslageri",
      "kopparslageri",
      "restaurering",
      "specialprojekt"
    ]);
    const ids = new Set();

    if (!Array.isArray(projects)) {
      errors.push("data/projects.json must contain an array of projects.");
    } else {
      checked.projects = projects.length;
      projects.forEach((project, index) => {
        const label = `data/projects.json project #${index + 1}`;
        if (!project || typeof project !== "object" || Array.isArray(project)) {
          errors.push(`${label} must be an object.`);
          return;
        }
        // id är frivilligt (Pages CMS skapar inget); bara dubbletter är fel
        if (project.id === undefined || project.id === "") {
          // inget id
        } else if (typeof project.id !== "string") {
          errors.push(`${label} has an id that is not text.`);
        } else if (ids.has(project.id)) {
          errors.push(`Duplicate project id in data/projects.json: "${project.id}".`);
        } else {
          ids.add(project.id);
        }
        if (typeof project.title !== "string" || !project.title.trim()) {
          errors.push(`${label} is missing a non-empty title.`);
        } else if (project.title.length > 70) {
          errors.push(`${label} has a title longer than 70 characters.`);
        }
        if (!allowedServices.has(project.service)) {
          errors.push(`${label} has an unknown service: "${project.service}".`);
        }
        if (project.imagePosition !== undefined && project.imagePosition !== "" &&
            !/^(100|\d{1,2})% (100|\d{1,2})%$/.test(String(project.imagePosition).trim())) {
          errors.push(`${label} has an invalid imagePosition: "${project.imagePosition}".`);
        }
        if (project.images !== undefined && !Array.isArray(project.images)) {
          errors.push(`${label} images must be an array.`);
        }

        // Samma ordning som site-utils.js projectImages(): images, annars äldre fält.
        const imagePaths = [project.cover, ...(Array.isArray(project.images)
          ? project.images
          : [project.hero, project.cardImage, ...(Array.isArray(project.gallery) ? project.gallery : [])])
        ].filter((imagePath) => typeof imagePath === "string" && imagePath.trim())
          .map((imagePath) => imagePath.trim().replace(/^\/+/, ""));
        if (project.published !== false && !imagePaths.length) {
          errors.push(`${label} is published but has no images.`);
        }
        for (const imagePath of new Set(imagePaths)) {
          checked.projectImages++;
          const resolvedImage = path.resolve(root, imagePath);
          if (!resolvedImage.startsWith(root + path.sep) || !fs.existsSync(resolvedImage)) {
            errors.push(`${label} references a missing or invalid project image: "${imagePath}".`);
          }
        }
      });
    }
  } catch (error) {
    errors.push(`Unable to validate data/projects.json: ${error.message}`);
  }
}

// Shared utilities must load before scripts that depend on window.JNPlSite.
const scriptDependencies = [
  { page: "projekt.html", dependency: "site-utils.js", consumer: "project.js" },
  ...[
    "tjanster/byggnadsplatslageri.html",
    "tjanster/kopparslageri.html",
    "tjanster/restaurering.html",
    "tjanster/specialprojekt.html"
  ].map((page) => ({ page, dependency: "../site-utils.js", consumer: "../service.js" }))
];
for (const { page, dependency, consumer } of scriptDependencies) {
  const pagePath = path.join(root, page);
  if (!fs.existsSync(pagePath)) {
    errors.push(`Expected page is missing: ${page}`);
    continue;
  }
  const html = fs.readFileSync(pagePath, "utf8");
  const dependencyIndex = html.indexOf(`src="${dependency}"`);
  const consumerIndex = html.indexOf(`src="${consumer}"`);
  if (dependencyIndex < 0 || consumerIndex < 0 || dependencyIndex > consumerIndex) {
    errors.push(`${page} must load ${dependency} before ${consumer}.`);
  }
}

// Keep the shared service map and the actual service pages in sync.
const serviceConfigMatch = fs.readFileSync(path.join(root, "site-utils.js"), "utf8")
  .match(/const services = Object\.freeze\(\{([\s\S]*?)\n  \}\);/);
if (!serviceConfigMatch) {
  errors.push("site-utils.js is missing the shared services configuration.");
} else {
  const configuredPaths = [...serviceConfigMatch[1].matchAll(/path:\s*"([^"]+)"/g)]
    .map((match) => match[1]);
  if (configuredPaths.length !== 4) {
    errors.push(`Expected four configured service pages, found ${configuredPaths.length}.`);
  }
  for (const servicePath of configuredPaths) {
    if (!fs.existsSync(path.join(root, servicePath))) {
      errors.push(`site-utils.js points to a missing service page: "${servicePath}".`);
    }
  }
}

for (const file of files.filter((item) => item.endsWith(".html"))) {
  const html = fs.readFileSync(file, "utf8");
  for (const match of html.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    checkReference(file, match[1], "HTML");
  }
}

for (const file of files.filter((item) => item.endsWith(".css"))) {
  const css = fs.readFileSync(file, "utf8");

  // The site switches between its two layout modes with orientation, not pixel width.
  // Small mobile refinements and height/hover queries remain allowed.
  if (["style.css", "undersidor.css", "header.css"].includes(path.basename(file))) {
    if (/@media[^{}]*max-width\s*:\s*(?:1100|1150)px/i.test(css)) {
      errors.push(`Obsolete intermediate desktop breakpoint found in ${relative(file)}.`);
    }
    if (/@media[^{}]*(?:min-width\s*:\s*(?:801|811)px|max-width\s*:\s*(?:800|810)px)/i.test(css)) {
      errors.push(`Old pixel layout boundary found in ${relative(file)}; use orientation.`);
    }
  }
  // Catch selector lists that lost their line break, e.g. ".a,n.b".
  if (/,n\.[a-z]/i.test(css)) {
    errors.push(`Broken selector list (",n.") found in ${relative(file)}.`);
  }
  for (const match of css.matchAll(/url\(\s*["']?([^"'\)]+)["']?\s*\)/gi)) {
    checkReference(file, match[1], "CSS asset");
  }
}

if (errors.length) {
  console.error(`Site validation failed with ${errors.length} issue(s):\n\n- ${errors.join("\n\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("Site validation passed.");
  console.log(`Checked ${checked.javascript} JavaScript files, ${checked.json} JSON files, ${checked.projects} projects, ${checked.projectImages} project images and ${checked.localReferences} local references.`);
}
