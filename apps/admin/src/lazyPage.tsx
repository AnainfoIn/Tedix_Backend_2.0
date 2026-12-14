import { ComponentType, lazy, Suspense } from 'react';
import { Loading } from 'react-admin';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = ComponentType<any>;

/**
 * A page whose code is downloaded the first time it is opened (React.lazy), shown with the usual loading spinner
 * meanwhile. Takes a loader of a NAMED export: lazyPage(() => import('./x').then((m) => m.XPage)).
 */
export function lazyPage(load: () => Promise<AnyComponent>): AnyComponent {
  const Lazy = lazy(() => load().then((component) => ({ default: component })));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Page = (props: any) => (
    <Suspense fallback={<Loading />}>
      <Lazy {...props} />
    </Suspense>
  );
  return Page;
}
