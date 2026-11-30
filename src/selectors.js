// Selector map for LinkedIn Jobs (AI-search UI at /jobs/search-results/), verified live 2026-11-16.
// Class names are hashed and unstable — everything anchors on aria-label, role, data-testid or componentkey.
export const S = {
  // header search box
  keywordInput: 'input[data-testid="typeahead-input"][placeholder="Describe the job you want"], header input[data-testid="typeahead-input"]',
  keywordClear: 'button[data-testid="typeahead-input-clear-button"]',

  // pill row (rendered twice; one copy is a hidden measuring row — always pick the hit-testable one)
  pill: (name) => `[role=button]:has([aria-label="Filter by ${name}"])`,
  pillNames: ['Date posted', 'Workplace type', 'Experience level', 'Employment type', 'Company'],
  allFiltersBtn: 'button[componentkey="SearchResults_AllFiltersButton"]',
  companyTypeahead: 'input[placeholder="Add a company"]',
  companyOptions: '[data-testid="typeahead-results-container"] [role=option]',

  // "Jobs filters" side panel (an <aside>, not a dialog)
  aside: 'aside[aria-hidden="false"]',
  asideClose: 'button[aria-label="Close"]',
  asideScroll: '[data-testid="lazy-column"]',
  option: (label) => `input[aria-label="${label}"]`,
  reset: 'button:has-text("Reset")',
  showResults: 'a:has-text("Show results")',

  // location
  locationBtn: '[role=button]:has([aria-label^="Location "])',
  locationPopup: 'div[popover]:has([componentkey="LocationTypeahead_TextEditor"])',
  locationText: '[role=textbox][aria-label="Location"]',
  locationClear: 'button[aria-label="Clear location"]',
  locationSuggestions: '#semanticSearchBoxLocationList a',
  distanceBtn: 'button:has-text("Within")',
  distanceSlider: 'input[type=range]',
  distanceBack: 'button[aria-label="Back"]',

  // results list + pagination
  resultsList: '[componentkey="SearchResultsMainContent"]',
  card: '[componentkey="SearchResultsMainContent"] div[role=button]',
  pageBtn: (n) => `button[aria-label="Page ${n}"]`,
  pageButtons: 'button[data-testid^="pagination-indicator-"]',
  nextPage: 'button[data-testid^="pagination-controls-next-button"]',

  // job detail pane
  detailTitleLink: 'a[href*="/jobs/view/"]',
  detailCompany: '[aria-label^="Company, "]',
  descriptionBox: '[data-testid="expandable-text-box"]',
  expandBtn: 'button[data-testid="expandable-text-button"]',
};

// Filter vocabulary exactly as LinkedIn labels it.
export const FILTERS = {
  datePosted: ['Past 24 hours', 'Past week', 'Past month'], // radio; URL: f_TPR=r86400 | r604800 | r2592000
  toggles: ['Easy Apply', 'Under 10 applicants', 'In my network', 'Verified'], // switches
  workplaceType: ['Remote', 'Hybrid', 'On-site'],
  experienceLevel: ['Entry-level', 'Senior', 'Manager', 'Director', 'Executive'],
  employmentType: ['Full-time', 'Part-time', 'Contract', 'Internship', 'Volunteer'],
};

// URL facts: /jobs/search/ redirects to /jobs/search-results/ and drops `location`.
// Working params: keywords, geoId, distance (miles, e.g. 25.0), f_TPR, f_SAL (facet ids joined by `$`).
// Company filter: f_C=<company id> (Salesforce=3185). Result counter caps at "99+".
// Known f_SAL ids: Remote=f_SA_id_225001:272001  Manager=f_SA_id_227001:278001  Full-time=f_SA_id_226001:272015
export const SEARCH_URL = 'https://www.linkedin.com/jobs/search-results/';
