"use client";

import Link from "next/link";
import { useIdentity } from "@/lib/auth-client";

export default function WelcomePage() {
  const { identity, loading } = useIdentity();

  return (
    <main className="page-shell">
      <section className="welcome-screen ecosystem-hero">
        <div className="ecosystem-copy">
          <p className="eyebrow">An open network for shared progress</p>
          <h1 className="page-title">
            Big challenges need more than one perspective.
          </h1>
          <p className="welcome-description">
            Share a problem in your own words. Find others facing it. Bring
            people with the right skills together to shape a practical response.
          </p>
          <div className="welcome-actions">
            <Link className="primary-button" href="/speak">
              Speak a problem
            </Link>
            <Link className="secondary-button" href="/speak?mode=knowledge">
              Share your knowledge
            </Link>
            <Link className="secondary-button" href="/discover">
              Explore public challenges
            </Link>
            {!loading && !identity && (
              <Link className="welcome-login" href="/register">
                Join the network
              </Link>
            )}
          </div>
          <p className="hero-trust-note">
            You review every suggested report before sharing. Private challenges
            stay out of public discovery.
          </p>
        </div>
        <div className="ecosystem-illustration" aria-label="How the community works">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="orbit-node node-problem">Problem</div>
          <div className="orbit-node node-community">Community</div>
          <div className="orbit-node node-solutions">Solutions</div>
          <div className="orbit-center">Shared<br />progress</div>
        </div>
      </section>

      <section className="ecosystem-pathways" aria-labelledby="pathways-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">From a voice to collective action</p>
            <h2 id="pathways-title">One place to start. Many ways to help.</h2>
          </div>
          <Link className="text-button" href="/discover">Browse the network</Link>
        </div>
        <div className="pathway-grid">
          <article className="pathway-card">
            <span className="pathway-number">01</span>
            <h3>Make a challenge visible</h3>
            <p>Speak naturally, review the suggested summary, then choose whether to share it with a community.</p>
            <Link href="/speak">Share a problem <span aria-hidden="true">→</span></Link>
          </article>
          <article className="pathway-card">
            <span className="pathway-number">02</span>
            <h3>Find shared context</h3>
            <p>Explore public challenges grouped around similar reports and see how many people are affected.</p>
            <Link href="/discover">Discover challenges <span aria-hidden="true">→</span></Link>
          </article>
          <article className="pathway-card">
            <span className="pathway-number">03</span>
            <h3>Contribute what you know</h3>
            <p>Join a challenge and propose an approach, the skills needed, resources, timeline, and expected impact.</p>
            <Link href="/discover">Find a challenge <span aria-hidden="true">→</span></Link>
          </article>
        </div>
        <p className="demo-disclaimer">
          Prototype note: AI structuring depends on a server-side provider configuration. Suggestions must be reviewed by the person submitting.
        </p>
      </section>
    </main>
  );
}
