import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

@Component({
  selector: 'app-coming-soon',
  standalone: true,
  template: `
    <section class="page">
      <h1>{{ title }}</h1>
      <div class="card pad">
        <b>Coming soon</b>
        <p style="margin-top: 6px;">{{ description }}</p>
      </div>
    </section>
  `,
})
export class ComingSoonComponent {
  private readonly route = inject(ActivatedRoute);
  protected readonly title = this.route.snapshot.data['title'] ?? 'Coming soon';
  protected readonly description =
    this.route.snapshot.data['description'] ?? 'This area is not yet implemented.';
}
