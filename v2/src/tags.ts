// The blog's tags. A post may only use tags listed here (src/content.config.ts checks),
// so the tag pages stay few and full instead of hundreds with one post each.
//
// Every post's FIRST tag must be a category: it is the post's primary tag, shown on
// cards. A post can carry more than one category. Topics are optional extras.
//
// The slug is the tag page's URL (/tag/<slug>/), the same URLs the Ghost site used.

export type Tag = { name: string; slug: string; description: string };

export const categories: Tag[] = [
  {
    name: ".NET",
    slug: "dotnet",
    description: "C#, ASP.NET Core and the .NET platform, from .NET Framework and ASP.NET vNext in 2014 to .NET 10: new releases, language features, APIs and performance.",
  },
  {
    name: "Dynamics 365 & Power Platform",
    slug: "dynamics-365-power-platform",
    description: "Dynamics CRM, Dynamics 365, Dataverse and the Power Platform: plug-ins, client scripting, Power Apps, Power Automate, Copilot Studio and ALM for solutions.",
  },
  {
    name: "DevOps",
    slug: "devops",
    description: "Building, deploying and running software: CI/CD pipelines, containers, Kubernetes, GitOps, infrastructure as code, observability and a self-hosted home lab.",
  },
  {
    name: "AI",
    slug: "ai",
    description: "Machine learning and AI for developers: from Azure Machine Learning and Cognitive Services to language models, RAG, AI agents and MCP in .NET and Dataverse.",
  },
  {
    name: "Tips & Tricks",
    slug: "tips-and-tricks",
    description: "Small things that make a developer's day better: tools, terminal setup, debugging, Git, code review and habits for learning.",
  },
];

export const topics: Tag[] = [
  { name: "C#", slug: "csharp", description: "C# language features, version by version." },
  { name: "ASP.NET Core", slug: "aspnet-core", description: "Web apps and APIs with ASP.NET Core, from ASP.NET 5 to minimal APIs." },
  { name: "Azure", slug: "azure", description: "Building on and deploying to Microsoft Azure." },
  { name: "Kubernetes", slug: "kubernetes", description: "Running workloads on Kubernetes, AKS and k3s." },
  { name: "Containers", slug: "containers", description: "Docker images and containerised .NET apps." },
  { name: "CI/CD", slug: "ci-cd", description: "Build and release pipelines: TeamCity, VSTS, Azure DevOps, GitHub Actions and Octopus Deploy." },
  { name: "GitOps", slug: "gitops", description: "Deploying from Git with Flux." },
  { name: "Infrastructure as Code", slug: "infrastructure-as-code", description: "ARM, Bicep, Terraform and OpenTofu." },
  { name: "Observability", slug: "observability", description: "Logging, metrics and tracing with Serilog and OpenTelemetry." },
  { name: "Home Lab", slug: "home-lab", description: "The small self-hosted server behind this blog: k3s, Flux, SOPS and Cloudflare Tunnel." },
  { name: "Performance", slug: "performance", description: "Measuring and improving speed: benchmarks, caching and Native AOT." },
  { name: "Dataverse", slug: "dataverse", description: "Dataverse (formerly Common Data Service): data modelling, APIs and performance." },
  { name: "Plug-ins", slug: "plug-ins", description: "Server-side extensions for Dynamics 365 and Dataverse." },
  { name: "ALM", slug: "alm", description: "Solutions, source control and automated deployment for Dynamics 365 and the Power Platform." },
  { name: "Machine Learning", slug: "machine-learning", description: "Training and using models: Azure ML, ML.NET, CNTK, computer vision and ONNX." },
  { name: "LLMs", slug: "llms", description: "Large language models: OpenAI, Azure OpenAI, local models, embeddings and RAG." },
  { name: "AI Agents", slug: "ai-agents", description: "Agents, tool calling, Copilot Studio and the Model Context Protocol (MCP)." },
  { name: "Productivity", slug: "productivity", description: "Editors, terminals, Git and the developer tools that save time every day." },
];

export const allTags = [...categories, ...topics];

export const tagByName = new Map(allTags.map((t) => [t.name, t]));
export const isCategory = (name: string) => categories.some((c) => c.name === name);
