package RT::Extension::RefreshExternalCF;

use strict;
use warnings;

our $VERSION = '6.0.1';

RT->AddJavaScript('refresh-external-cf.js');
RT->AddStyleSheets('refresh-external-cf.css');

=head1 NAME

RT::Extension::RefreshExternalCF - Per-field "refresh" button for Select
custom fields whose values come from RT::CustomFieldValues::External

=head1 DESCRIPTION

For every "Select" custom field whose values source is a subclass of
L<RT::CustomFieldValues::External> (and whose render type is "Select box"
or "Dropdown"), this extension adds a small refresh button beside the
field on edit forms (ticket/asset create and modify, inline edit, Quick
Create, bulk update, SelfService, ...).

Clicking the button asks RT to re-run that field's C<ExternalValues> and
re-renders I<only that field's> select box via htmx, keeping whatever the
user currently has selected (if the value still exists in the new list).
Nothing else on the page is touched and nothing is saved.

=head1 INSTALLATION

=over

=item C<perl Makefile.PL>

=item C<make>

=item C<make install>

May need root permissions.

=item Edit your F</opt/rt6/etc/RT_SiteConfig.pm>

    Plugin('RT::Extension::RefreshExternalCF');

=item Clear your mason cache

    rm -rf /opt/rt6/var/mason_data/obj

=item Restart your webserver

=back

=head1 CONFIGURATION

By default every eligible custom field gets a button. To limit it to
specific fields, list their names or ids:

    Set( @RefreshExternalCFFields, 'Department', 'Cost Center', 42 );

=head2 Lazy loading

Fields listed in C<%RefreshExternalCFLazy> (by name or id) render as a
placeholder holding only their current value(s); the source is not called
until the field is needed:

    Set( %RefreshExternalCFLazy,
        'Orders'   => 'focus',     # load when the user opens/focuses it
        'Big List' => 'visible',   # load when it scrolls into view
    );

A lazy field that is "based on" another field (a cascade child) also loads
whenever the parent's value(s) change. If its source implements
C<ExternalValuesForCategories> (below), only
the categories selected in the parent are fetched -- one, or several for a
multi-value parent (shown grouped by category); otherwise the full list is
loaded once and RT's own cascade code filters it from then on.

=head1 OPTIONAL HOOKS FOR YOUR SOURCE CLASS

Besides C<ExternalValues> (the whole list), a source class can offer two
narrower fetches, and a cache-clearing method to pair with each fetch.
All are optional; the arguments are arrayrefs of strings from the browser
or from RT's database, so treat them as untrusted input.

    Fetch                                   Clears its cache
    ExternalValues                          ClearCache
    ExternalValuesForCategories(\@cats)     ClearCacheForCategories(\@cats)
    ExternalValuesForNames(\@names)         ClearCacheForNames(\@names)

(Before 6.0.1 there were C<ExternalValuesForCategory( CATEGORY )>, for one
category, and C<RefreshExternalValues( [ Category => CATEGORY ] )>. Neither
is called any more: rename them in your source class, giving
C<ExternalValuesForCategories> a list.)

=head2 ExternalValuesForCategories CATEGORIES

For lazy cascade children: return the same arrayref of hashrefs as
C<ExternalValues>, but only the values in these categories (the parent
field's selected values: one, or several for a multi-value parent), plus
any values without a category, which apply to every category. Called once
per load with every category needed. Include C<category> in each hashref;
when one category was asked for, a value without one is shown under it.
Without this method the full list is loaded and RT's cascade filters it.

    sub ExternalValuesForCategories {
        my ( $self, $categories ) = @_;
        return [ map { { name => $_->{id}, category => $_->{customer} } }
                 fetch_orders_for_customers(@$categories) ];
    }

=head2 ExternalValuesForNames NAMES

Used on the search page. Return the same arrayref of hashrefs as
C<ExternalValues>, but only for the values with these names. The Query
Builder lists only the values stored in RT for the field and looks their
descriptions up with this, instead of loading the whole list (see
L</SearchValues>). Without it, the stored names are listed as they are.
RT::Extension::CFValueDescriptions uses the same method on the ticket view
and in search results.

    sub ExternalValuesForNames {
        my ( $self, $names ) = @_;
        return [ map { { name => $_->{id}, description => $_->{title} } }
                 lookup_by_ids(@$names) ];
    }

=head2 ClearCache, ClearCacheForCategories CATEGORIES, ClearCacheForNames NAMES

RT itself does not cache external values between requests (it only
memoizes them for the duration of one request via
C<CachedCustomFieldValues>), so a plain re-render already calls your fetch
methods again. If your source class keeps its own cache (in-process,
Memcached, a file, ...), implement the clearing method paired with each
fetch you cache. They only drop cached values; the field is then drawn
again, which calls the fetch. They are called, as object methods on a
fresh instance, I<only> when the user clicks a refresh button (never when
a lazy field loads):

=over

=item * on an edit page, for a field showing its whole list:
C<ClearCache>;

=item * on an edit page, for a lazy child showing some categories:
C<ClearCacheForCategories> with those categories, once;

=item * on the search page: C<ClearCacheForNames> with the values stored
in RT for the field (the names it is about to look up), then
C<ExternalValuesForNames>. The whole list's cache is left alone.

=back

Each is called only for its own fetch: a source without
C<ClearCacheForNames> gets nothing cleared on the search page, not
C<ClearCache>. A clearing method that dies is logged as an error and the
values are read anyway.

    package RT::CustomFieldValues::MySource;
    use base qw(RT::CustomFieldValues::External);

    my ( %LIST, %BY_CATEGORY );

    sub SourceDescription { 'My Source' }

    sub ExternalValues {
        my $self = shift;
        return $LIST{ $self->{'__external_cf'} } ||= fetch_from_remote( $self->{'__external_cf'} );
    }
    sub ClearCache { my $self = shift; delete $LIST{ $self->{'__external_cf'} } }

    sub ClearCacheForCategories {
        my ( $self, $categories ) = @_;
        delete $BY_CATEGORY{ $self->{'__external_cf'} }{$_} for @$categories;
    }

=head1 METHODS

=head2 Enabled CUSTOMFIELD

Returns true if the refresh button should be offered for this custom field.

=cut

sub Enabled {
    my $class = shift;
    my $cf    = shift or return 0;

    return 0 unless $cf->id;
    return 0 unless ( $cf->Type // '' ) eq 'Select';
    return 0 unless $cf->IsExternalValues;

    my @only = grep { defined && length } RT->Config->Get('RefreshExternalCFFields');
    if (@only) {
        my %ok = map { lc($_) => 1 } @only;
        return 0 unless $ok{ $cf->id } || $ok{ lc $cf->Name };
    }

    return 1;
}

=head2 IsSelectRenderType RENDERTYPE

The button only makes sense for the select-style render types
("Select box" and "Dropdown"), not radio lists or checkboxes.

=cut

sub IsSelectRenderType {
    my $class = shift;
    my $type  = shift // '';
    return $type eq 'List' || $type eq 'Checkbox' ? 0 : 1;
}

=head2 LazyMode CUSTOMFIELD

Returns C<'focus'> or C<'visible'> if this custom field is configured in
C<%RefreshExternalCFLazy> (by name or id), otherwise undef. Unknown mode
strings are treated as C<'focus'>.

=cut

sub LazyMode {
    my $class = shift;
    my $cf    = shift or return undef;
    return undef unless $class->Enabled($cf);

    # Not set: an empty hash (RT returns undef for an option never set).
    my %lazy = %{ RT->Config->Get('RefreshExternalCFLazy') || {} };
    return undef unless %lazy;

    my %by_key = map { lc($_) => $lazy{$_} } keys %lazy;
    my $mode   = $by_key{ $cf->id } // $by_key{ lc $cf->Name };
    return undef unless defined $mode;

    $mode = lc $mode;
    return $mode eq 'visible' ? 'visible' : 'focus';
}

=head2 SupportsCategory VALUES

True if the external values object (from C<< $cf->Values >>) can fetch
individual categories (C<ExternalValuesForCategories>).

=cut

sub SupportsCategory {
    my $class  = shift;
    my $values = shift or return 0;
    return $values->can('ExternalValuesForCategories') ? 1 : 0;
}

=head2 FetchCategories VALUES, CATEGORIES

The values for the given categories (the parent field's selected values),
as one arrayref of hashrefs: values without a category first, then the
categories in the order given, each sorted the way RT sorts external
values. One call to the source's C<< ExternalValuesForCategories( [CATEGORIES] ) >>.
When one category is asked for, values without a C<category> key are
attributed to it. Dies if the source returns something that isn't an
arrayref.

=cut

sub FetchCategories {
    my $class      = shift;
    my $values     = shift;
    my @categories = @_;
    return [] unless @categories;

    my $list = $values->ExternalValuesForCategories( [@categories] );
    die "ExternalValuesForCategories did not return an array reference\n"
        unless ref $list eq 'ARRAY';
    my @rows = grep { ref $_ eq 'HASH' } @$list;
    if ( @categories == 1 ) {
        $_->{category} //= $categories[0] for @rows;
    }

    # Group by category in the order requested (anything else first, e.g.
    # values that apply to every category), keeping RT's sort within each.
    my %rank;
    @rank{@categories} = ( 1 .. @categories );
    my $i      = 0;
    my @sorted = map { [ $_, $i++ ] } $values->_SortValues(@rows);
    return [
        map { $_->[0] }
        sort {
            ( $rank{ $a->[0]{category} // '' } // 0 ) <=> ( $rank{ $b->[0]{category} // '' } // 0 )
                || $a->[1] <=> $b->[1]
        } @sorted
    ];
}

=head2 ShowEmptyOption CUSTOMFIELD, ARGS

Mirrors the "(no value)" option rule in RT's
F</Elements/EditCustomFieldSelect>, so lazy placeholders and per-category
lists look like the real widget.

=cut

sub ShowEmptyOption {
    my $class = shift;
    my $cf    = shift;
    my %args  = @_;

    return 0 if $args{Multiple};
    return $args{ShowEmptyOption} if exists $args{ShowEmptyOption};
    return 1 if $cf->MatchPattern('');

    if ( $cf->SupportDefaultValues ) {
        my ($on) = grep { $_->isa( $cf->RecordClassFromLookupType ) } $cf->ACLEquivalenceObjects;
        my $default = $cf->DefaultValues( Object => $on || RT->System );
        return 1 unless defined $default && length $default;
    }
    return 0;
}

=head2 StoredValues CF

Search page only. The distinct values currently set on any record (ticket,
asset, transaction, per the CF's lookup type) for this CF, sorted. Read
as the system user: listing values from records the user can't see is
intended (they come from the same source the user can already see). One
C<SELECT DISTINCT> on ObjectCustomFieldValues; no call to the source.

=cut

sub StoredValues {
    my $class = shift;
    my $cf    = shift or return ();
    return () unless $cf->id;

    my $ocfvs = RT::ObjectCustomFieldValues->new( RT->SystemUser );
    $ocfvs->LimitToCustomField( $cf->id );
    $ocfvs->Limit( FIELD => 'ObjectType', VALUE => $cf->ObjectTypeFromLookupType );
    # Current values only: TicketSQL "=" never matches historical
    # (disabled) rows. DistinctFieldValues skips RT's automatic
    # Disabled = 0 limit, so add it here.
    $ocfvs->Limit( FIELD => 'Disabled', VALUE => 0 );

    my @values = eval { $ocfvs->DistinctFieldValues( Field => 'Content', Order => 'ASC' ) };
    if ($@) {
        RT->Logger->error( "RefreshExternalCF: reading stored values of CF " . $cf->id . " failed: $@" );
        return ();
    }
    return grep { defined && length } @values;
}

=head2 SearchValues CF

Search page only: the values for the Query Builder's dropdown, without
loading the field's whole list. Returns two arrayrefs, C<( \@values,
\@not_in_source )>. With C<< ClearCache => 1 >> (the refresh button), the
source's C<ClearCacheForNames> is called first, if it has one, with the
names about to be looked up.

=over

=item * the values stored in RT (L</StoredValues>) that the source's
C<ExternalValuesForNames> returns, as the hashrefs it returns them (with
their descriptions and other fields, for
RT::Extension::CFValueDescriptions), one per name, in the source's
C<sortorder> if it gives one, else by name;

=item * the stored names it doesn't return (the "Not in ..." group).

=back

Without C<ExternalValuesForNames>, or if it fails (logged as a warning),
every stored name is returned as C<< { name => NAME } >> and nothing is
"not in the source": there's no way to tell without the list.

=cut

sub SearchValues {
    my $class = shift;
    my $cf    = shift or return ( [], [] );
    my %args  = @_;
    my @names = $class->StoredValues($cf) or return ( [], [] );
    my $plain = sub { ( [ map { { name => $_ } } @names ], [] ) };

    my $source = $cf->Values;    # loads the source class; fetches nothing
    return $plain->() unless $source->can('ExternalValuesForNames');
    if ( $args{ClearCache} && $source->can('ClearCacheForNames') ) {
        eval { $source->ClearCacheForNames( [@names] ); 1 }
            or RT->Logger->error( "RefreshExternalCF: " . ref($source) . "->ClearCacheForNames failed: $@" );
    }

    my $list = eval { $source->ExternalValuesForNames( [@names] ) };
    my $error = $@;    # before anything else can reset it
    if ( ref $list ne 'ARRAY' ) {
        chomp $error;
        RT->Logger->warning( "RefreshExternalCF: ExternalValuesForNames for custom field '" . $cf->Name . "' "
            . ( length $error ? "failed: $error" : 'did not return an array reference' ) . "; listing the stored names" );
        return $plain->();
    }

    my %stored = map { $names[$_] => $_ } 0 .. $#names;    # name => position (by name)
    my ( %found, @values );
    for my $v (@$list) {
        next unless ref $v eq 'HASH' && defined $v->{name} && exists $stored{ $v->{name} };
        push @values, $v unless $found{ $v->{name} }++;    # one per name: the first
    }
    my $order = sub { my $o = $_[0]{sortorder}; defined $o && $o =~ /^-?\d+(?:\.\d+)?$/ ? $o : undef };
    @values = sort {
        my ( $x, $y ) = ( $order->($a), $order->($b) );
        ( defined $x && defined $y ? $x <=> $y : defined $x ? -1 : defined $y ? 1 : 0 )
            || $stored{ $a->{name} } <=> $stored{ $b->{name} }
    } @values;
    return ( \@values, [ grep { !$found{$_} } @names ] );
}

=head2 SourceLabel CF

The source's C<SourceDescription>, for the search page's
"Not in ..." group. Falls back to "source".

=cut

sub SourceLabel {
    my $class = shift;
    my $cf    = shift or return 'source';
    # ->Values loads the source class without fetching anything.
    my $desc = eval { my $v = $cf->Values; $v->can('SourceDescription') ? $v->SourceDescription : undef };
    return defined $desc && length $desc ? $desc : 'source';
}

=head2 CurrentValues ARGS

The field's current value(s), worked out the way
F</Elements/EditCustomFieldSelect> does from its C<Default> and C<Values>
arguments.

=cut

sub CurrentValues {
    my $class = shift;
    my %args  = @_;

    my $default = $args{Default};
    my @values  = ref $default eq 'ARRAY' ? @$default : ( defined $default ? ($default) : () );
    @values = grep { defined && length } @values;

    if ( !@values && $args{Values} ) {
        @values = map { $_->Content } @{ $args{Values}->ItemsArrayRef || [] };
    }
    return @values;
}

=head1 AUTHOR

Written for mikeg@bsd-box.net.

=head1 LICENSE AND COPYRIGHT

This software is free software, licensed under the GNU General Public
License, Version 2, June 1991.

=cut

1;
