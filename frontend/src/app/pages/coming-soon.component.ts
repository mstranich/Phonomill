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
        <p class="note" style="margin-top: 8px;">Planned in card {{ card }}.</p>
      </div>
    </section>
  `,
})
export class ComingSoonComponent {
  private readonly route = inject(ActivatedRoute);
  protected readonly title = this.route.snapshot.data['title'] ?? 'Coming soon';
  protected readonly card = this.route.snapshot.data['card'] ?? '';
  protected readonly description =
    this.route.snapshot.data['description'] ?? 'This area is not yet implemented.';
}
