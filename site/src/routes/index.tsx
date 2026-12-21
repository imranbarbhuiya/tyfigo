import { createFileRoute, Link } from '@tanstack/react-router';
import { HomeLayout } from 'fumadocs-ui/layouts/home';

import { Logo, targets } from '@/components/logos';
import { baseOptions } from '@/lib/layout.shared';
import { githubUrl, site } from '@/lib/shared';

export const Route = createFileRoute('/')({
	component: Home,
});

const layers = [
	{
		file: 'app.config.yaml',
		note: 'base',
		lines: ['server:', '  host: localhost', '  port: ${PORT:-3000}', 'features: [search]'],
	},
	{
		file: 'app.production.config.yaml',
		note: 'APP_ENV=production',
		lines: ['server:', '  host: 0.0.0.0', 'features: [search, billing]'],
	},
	{ file: '.env', note: 'values only', lines: ['PORT=8080'] },
];

function Home() {
	return (
		<HomeLayout {...baseOptions()}>
			<main className="tf-home">
				<section className="tf-hero">
					<div className="tf-hero-copy">
						<h1>Catch configuration mistakes before deployment.</h1>
						<p>
							Keep config in layered files, declare its shape in a TypeScript contract, and run{' '}
							<code>tyfigo check</code> in CI. Every environment is merged and validated, and each mistake points at its
							line in the config file.
						</p>
						<div className="tf-actions">
							<Link className="tf-button tf-button-primary" to="/docs/$" params={{ _splat: 'getting-started' }}>
								Get started
							</Link>
							<Link className="tf-button" to="/docs/$" params={{ _splat: '' }}>
								Read the introduction
							</Link>
						</div>
						<pre className="tf-install">
							<code>npm i tyfigo</code>
						</pre>
					</div>

					<figure className="tf-stack" aria-label="Three layers merged into one typed config">
						<ol className="tf-sheets">
							{layers.map((layer) => (
								<li key={layer.file} className="tf-sheet">
									<header>
										<span className="tf-sheet-file">{layer.file}</span>
										<span className="tf-sheet-note">{layer.note}</span>
									</header>
									<pre>
										<code>
											{layer.lines
												.join('\n')
												.split(/(\$\{[^}]+\})/u)
												.map((part, index) =>
													index % 2 === 1 ? (
														<mark key={part} className="tf-placeholder">
															{part}
														</mark>
													) : (
														part
													),
												)}
										</code>
									</pre>
								</li>
							))}
						</ol>
						<figcaption className="tf-result">
							<pre>
								<code>
									<span className="tf-c">{"import contract from './config/app.ts';\n\n"}</span>
									{'const config = await contract.load();\n'}
									{'config.server.port  '}
									<span className="tf-c">{'// 8080, decoded by the PORT schema\n'}</span>
									{'config.server.host  '}
									<span className="tf-c">{"// '0.0.0.0'\n"}</span>
									{'config.features     '}
									<span className="tf-c">{"// ['search', 'billing']"}</span>
								</code>
							</pre>
						</figcaption>
					</figure>
				</section>

				<section className="tf-split">
					<div>
						<h2>Checked in CI</h2>
						<p>
							<code>tyfigo check</code> merges and validates every environment without reading a secret, and reports
							each problem as <code>file:line:column</code>. Add <code>--dotenv</code> to check the resolved values too.
						</p>
					</div>
					<div>
						<h2>Checked as you type</h2>
						<p>
							With TypeScript 7.1, the content mapper checks every layer against the contract inside <code>tsc</code>{' '}
							and the editor. Placeholders such as <code>{'${DATABASE_URL}'}</code> are decoded by the schema you
							declare for each variable.
						</p>
					</div>
				</section>

				<section className="tf-targets">
					<h2>Runs where your code runs</h2>
					<div className="tf-marquee">
						{[0, 1].map((copy) => (
							<ul key={copy} aria-hidden={copy === 1 || undefined}>
								{targets.map(({ name, path, icon }) => (
									<li key={path}>
										<Link to="/docs/$" params={{ _splat: path }} tabIndex={copy === 1 ? -1 : undefined}>
											<Logo icon={icon} />
											{name}
										</Link>
									</li>
								))}
							</ul>
						))}
					</div>
				</section>

				<footer className="tf-footer">
					{site.name} is MIT licensed. The source and examples are on <a href={githubUrl}>GitHub</a>.
				</footer>
			</main>
		</HomeLayout>
	);
}
